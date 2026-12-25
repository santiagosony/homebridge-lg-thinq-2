import { describe, test, expect, jest } from '@jest/globals';
import Helper, {
  lookupEnum,
  loopupEnum,
  thinq1SnapshotForDeviceType,
} from './helper.js';
import { Device } from '../lib/Device.js';
import { DeviceType } from '../lib/constants.js';
import type { DeviceModel } from '../lib/DeviceModel.js';
import AirState from './transforms/AirState.js';

const createAcModel = (decodedMonitor: Record<string, unknown>, tempMin = 16) => ({
  data: { Value: { TempCfg: { default: '18' } } },
  decodeMonitor: jest.fn(() => decodedMonitor),
  enumName: jest.fn((key: string, value: unknown) => {
    if (key === 'Operation' && value === '0') {
      return '@AC_MAIN_OPERATION_OFF_W';
    }

    return '@AC_MAIN_OPERATION_RIGHT_ON_W';
  }),
  value: jest.fn((key: string) => {
    if (key === 'TempCur' || key === 'TempCfg') {
      return {
        min: tempMin,
        max: 30,
      };
    }

    return null;
  }),
}) as unknown as DeviceModel;

describe('v1 Helper.prepareControlData', () => {
  test('builds BINARY(BYTE) payload with boolean -> numeric coercion', () => {
    const device = new Device({
      deviceId: 'dev1',
      alias: 'd',
      modelJsonUri: '',
      deviceType: 0,
      snapshot: { raw: {} },
    } as any);

    device.deviceModel = {
      data: {
        ControlWifi: {
          type: 'BINARY(BYTE)',
          action: { SetControl: { data: '[{{myKey}}]' } },
        },
      },
    } as any;

    const out = Helper.prepareControlData(device as any, 'myKey', true as any);

    expect(out.value).toBe('ControlData');
    const expected = Buffer.from(String.fromCharCode(1)).toString('base64');
    expect(out.data).toBe(expected);
    expect(out.format).toBe('B64');
  });

  test('non-numeric replacement falls back to 0', () => {
    const device = new Device({
      deviceId: 'dev2',
      alias: 'd',
      modelJsonUri: '',
      deviceType: 0,
      snapshot: { raw: {} },
    } as any);

    device.deviceModel = {
      data: {
        ControlWifi: {
          type: 'BINARY(BYTE)',
          action: { SetControl: { data: '[{{k}}]' } },
        },
      },
    } as any;

    const out = Helper.prepareControlData(device as any, 'k', 'non-numeric');
    const expected = Buffer.from(String.fromCharCode(0)).toString('base64');
    expect(out.data).toBe(expected);
  });

  test('does not mutate the cached raw snapshot when building a control payload', () => {
    const raw = {
      k: 0,
      unchanged: 2,
    };
    const device = new Device({
      deviceId: 'dev3',
      alias: 'd',
      modelJsonUri: '',
      deviceType: 0,
      snapshot: { raw },
    } as any);

    device.deviceModel = {
      data: {
        ControlWifi: {
          type: 'BINARY(BYTE)',
          action: { SetControl: { data: '[{{k}},{{unchanged}}]' } },
        },
      },
    } as any;

    Helper.prepareControlData(device as any, 'k', true);

    expect(raw).toEqual({
      k: 0,
      unchanged: 2,
    });
  });
});

describe('v1 Helper transforms', () => {
  test('initializes an empty ThinQ1 AC monitor as off using model temperature defaults', () => {
    const snapshot = thinq1SnapshotForDeviceType('AC', createAcModel({}, 10.5), {});

    expect(snapshot).toEqual(expect.objectContaining({
      'airState.operation': false,
      'airState.opMode': 0,
      'airState.tempState.current': 10.5,
      'airState.tempState.target': 18,
      'airState.windStrength': 0,
    }));
  });

  test.each([false, true])('preserves previous AC state when a monitor read is empty (power %s)', operation => {
    const previous = {
      'airState.operation': operation,
      'airState.opMode': 8,
      'airState.tempState.current': operation ? 24 : 26,
      'airState.tempState.target': operation ? 23 : 25,
      'airState.windStrength': operation ? 4 : 2,
    };
    const device = new Device({
      deviceId: 'dev-ac',
      alias: 'AC',
      modelJsonUri: '',
      deviceType: DeviceType.AC,
      snapshot: { ...previous },
    });
    device.deviceModel = createAcModel({}, 10.5);

    Helper.transform(device, {});

    expect(device.snapshot).toEqual(expect.objectContaining(previous));
  });

  test('updates only values present in a partial AC monitor read', () => {
    const previous = {
      'airState.operation': false,
      'airState.opMode': 8,
      'airState.tempState.current': 26,
      'airState.tempState.target': 25,
      'airState.windStrength': 2,
    };
    const snapshot = thinq1SnapshotForDeviceType('AC', createAcModel({}, 10.5), { TempCur: '25.5' }, previous);

    expect(snapshot).toEqual(expect.objectContaining({ ...previous, 'airState.tempState.current': 25.5 }));
  });

  test('retains previous numeric values for empty or invalid monitor fields and applies explicit zero values', () => {
    const previous = {
      'airState.operation': false,
      'airState.opMode': 8,
      'airState.tempState.target': 25,
      'airState.windStrength': 2,
    };
    const model = createAcModel({});
    const invalid = thinq1SnapshotForDeviceType('AC', model, {
      Operation: '', OpMode: 'invalid', TempCfg: '', WindStrength: 'Infinity',
    }, previous);
    expect(invalid).toEqual(expect.objectContaining(previous));

    const explicit = thinq1SnapshotForDeviceType('AC', model, {
      Operation: '1', OpMode: '0', TempCfg: '22', WindStrength: '0',
    }, previous);
    expect(explicit).toEqual(expect.objectContaining({
      'airState.operation': true,
      'airState.opMode': 0,
      'airState.tempState.target': 22,
      'airState.windStrength': 0,
    }));
  });

  test('uses zero when missing numeric values have neither a valid previous value nor a model default', () => {
    const model = createAcModel({});
    model.data.Value = {};
    const snapshot = AirState(model, { OpMode: ' ', TempCfg: 'invalid', WindStrength: null }, {
      'airState.operation': '1',
      'airState.opMode': 'invalid',
      'airState.tempState.target': null,
      'airState.windStrength': Infinity,
    });

    expect(snapshot).toEqual(expect.objectContaining({
      'airState.operation': false,
      'airState.opMode': 0,
      'airState.tempState.target': 0,
      'airState.windStrength': 0,
    }));
  });

  test('uses explicit operation transitions even without enum mappings', () => {
    const model = createAcModel({});
    model.enumName = jest.fn(() => '@AC_MAIN_OPERATION_OFF_W');
    let previous: Record<string, unknown> = { 'airState.operation': false };
    for (const [operation, expected] of [['1', true], ['256', true], ['257', true], [true, true], ['0', false], [0, false], [false, false]] as const) {
      previous = AirState(model, { Operation: operation }, previous);
      expect(previous['airState.operation']).toBe(expected);
    }
  });

  test('selects a ThinQ1 snapshot transform by device type', () => {
    const model = createAcModel({
      Operation: '1',
      OpMode: '4',
      TempCur: '12',
      TempCfg: '24',
      WindStrength: '3',
    });

    const snapshot = thinq1SnapshotForDeviceType('AC', model, model.decodeMonitor({}));

    expect(snapshot).toEqual(expect.objectContaining({
      'airState.operation': true,
      'airState.opMode': 4,
      'airState.tempState.current': 16,
      'airState.tempState.target': 24,
      'airState.windStrength': 3,
    }));
  });

  test('treats a raw Operation value of 0 as off when the enum mapping is missing', () => {
    const model = createAcModel({
      Operation: '0',
      OpMode: '8',
    });
    model.enumName = jest.fn(() => null);

    const snapshot = thinq1SnapshotForDeviceType('AC', model, model.decodeMonitor({}));

    expect(snapshot).toEqual(expect.objectContaining({
      'airState.operation': false,
      'airState.opMode': 8,
    }));
  });

  test('marks transformed ThinQ1 snapshots online and preserves raw monitor data', () => {
    const decodedMonitor = {
      Operation: '1',
      OpMode: '4',
      TempCur: '25',
      TempCfg: '24',
    };
    const device = new Device({
      deviceId: 'dev-ac',
      alias: 'AC',
      modelJsonUri: '',
      deviceType: DeviceType.AC,
      snapshot: {},
    } as any);
    device.deviceModel = createAcModel(decodedMonitor);

    Helper.transform(device, { encoded: 'monitor' });

    expect(device.data.online).toBe(true);
    expect(device.snapshot.online).toBe(true);
    expect(device.snapshot.raw).toBe(decodedMonitor);
    expect(device.snapshot['airState.tempState.current']).toBe(25);
  });

  test.each([
    { description: 'missing', tempValues: {} },
    { description: 'zero', tempValues: { TempCur: '0' } },
    { description: 'below the model minimum', tempValues: { TempCur: '10' } },
  ])('preserves the previous current temperature when TempCur is $description', ({ tempValues }) => {
    const decodedMonitor = {
      Operation: '1',
      OpMode: '0',
      ...tempValues,
    };
    const device = new Device({
      deviceId: 'dev-ac',
      alias: 'AC',
      modelJsonUri: '',
      deviceType: DeviceType.AC,
      snapshot: { 'airState.tempState.current': 22 },
    } as any);
    device.deviceModel = createAcModel(decodedMonitor, 10.5);

    Helper.transform(device, null);

    expect(device.snapshot['airState.tempState.current']).toBe(22);
  });

  test('updates current temperature when ThinQ1 reports a valid value', () => {
    const device = new Device({
      deviceId: 'dev-ac',
      alias: 'AC',
      modelJsonUri: '',
      deviceType: DeviceType.AC,
      snapshot: { 'airState.tempState.current': 22 },
    } as any);
    device.deviceModel = createAcModel({
      Operation: '1',
      OpMode: '0',
      TempCur: '25',
    }, 10.5);

    Helper.transform(device, { encoded: 'valid-monitor' });

    expect(device.snapshot['airState.tempState.current']).toBe(25);
  });

  test('leaves unsupported ThinQ1 device types unchanged', () => {
    const model = createAcModel({});
    const device = new Device({
      deviceId: 'unsupported',
      alias: 'Unsupported',
      modelJsonUri: '',
      deviceType: DeviceType.TV,
      snapshot: { existing: true },
    } as any);
    device.deviceModel = model;

    Helper.transform(device, { raw: true });

    expect(device.snapshot).toEqual({ existing: true });
  });

  test('looks up decoded monitor enum names with the corrected helper name', () => {
    const model = createAcModel({});
    const decodedMonitor = { Operation: '1' };

    expect(lookupEnum(model, decodedMonitor, 'Operation')).toBe('@AC_MAIN_OPERATION_RIGHT_ON_W');
    expect(loopupEnum(model, decodedMonitor, 'Operation')).toBe('@AC_MAIN_OPERATION_RIGHT_ON_W');
    expect(lookupEnum(model, decodedMonitor, 'Missing')).toBeNull();
  });
});
