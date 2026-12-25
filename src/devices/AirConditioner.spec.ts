import { describe, expect, jest, test } from '@jest/globals';
import { isDeviceOnlineForHomeKit } from '../baseDevice.js';
import type { Device } from '../lib/Device.js';
import AirConditioner from './AirConditioner.js';
import ThinQ1AirConditioner from '../v1/devices/AC.js';
import {
  ACModelType,
  ACStatus,
  Config,
  FAN_SPEED_AUTO,
  airQualityCharacteristicUpdateFromState,
  coolModeFeatureCommandFromState,
  fanCharacteristicUpdateFromState,
  fanRotationSpeedProps,
  fanV2CharacteristicUpdateFromState,
  featureToggleValue,
  heaterCoolerCharacteristicUpdateFromState,
  humiditySensorCharacteristicUpdateFromState,
  isSwingModeEnabled,
  modeButtonsFromConfig,
  modelFeatureToggleValue,
  readAirConditionerState,
  swingCommandsForMode,
  targetHeaterCoolerSetupForConfig,
  targetOpModeFromHomeKit,
  temperatureRangePropsFromRange,
  temperatureKeepAliveCommandForDevice,
  temperatureSensorCharacteristicUpdateFromState,
  thresholdTemperatureUpdateFromState,
  windStrengthFromRotationSpeed,
  windStrengthFromTargetFanState,
} from './AirConditioner.js';

const baseConfig: Config = {
  ac_swing_mode: 'BOTH',
  ac_air_quality: false,
  ac_mode: 'BOTH',
  ac_temperature_sensor: false,
  ac_humidity_sensor: false,
  ac_led_control: false,
  ac_fan_control: false,
  ac_jet_control: false,
  ac_temperature_unit: 'c',
  ac_buttons: [],
  ac_air_clean: false,
  ac_energy_save: false,
};

const createDevice = (modelType = ACModelType.RAC) => ({
  deviceModel: {
    data: {
      Info: {
        modelType,
      },
    },
    lookupMonitorValue: jest.fn(),
    value: jest.fn(),
  },
}) as unknown as Device;

const logger = {
  warn: jest.fn(),
} as any;

function createAirConditionerHarness(
  platformType: string,
  snapshot: Record<string, any>,
  modelName = 'WIN_056905_WW',
) {
  const device = {
    id: 'device-1',
    name: 'Air conditioner',
    model: modelName,
    platform: platformType,
    online: true,
    snapshot,
    data: {
      snapshot,
      platformType,
    },
    deviceModel: {
      data: {
        Info: { modelType: ACModelType.RAC },
        Value: {
          OpMode: {
            option: {
              '8': '@AC_MAIN_OPERATION_MODE_ENERGY_SAVER_W',
            },
          },
        },
      },
      enumValue: jest.fn((_key: string, name: string) => name === '@AC_MAIN_OPERATION_OFF_W' ? '0' : '1'),
    },
  } as unknown as Device;
  const thinq1DeviceControl = jest.fn<(...args: [Device, string, unknown]) => Promise<{ returnCd: string }>>()
    .mockResolvedValue({ returnCd: '0000' });
  const deviceControl = jest.fn<(...args: [string, Record<string, any>]) => Promise<boolean>>().mockResolvedValue(true);
  const energySaveCharacteristic = { updateCharacteristic: jest.fn() };
  const buttonCharacteristic: any = { onGet: jest.fn(), onSet: jest.fn() };
  buttonCharacteristic.onGet.mockReturnValue(buttonCharacteristic);
  buttonCharacteristic.onSet.mockReturnValue(buttonCharacteristic);
  const energySaveSwitch = {
    addOptionalCharacteristic: jest.fn(),
    setCharacteristic: jest.fn(),
    getCharacteristic: jest.fn(() => buttonCharacteristic),
  };
  const ac = Object.create(platformType === 'thinq1' ? ThinQ1AirConditioner.prototype : AirConditioner.prototype) as any;
  ac.controlQueue = Promise.resolve();
  ac.accessory = {
    context: { device },
    getService: jest.fn(() => null),
    addService: jest.fn(() => energySaveSwitch),
    removeService: jest.fn(),
  };
  ac.platform = {
    Service: { Switch: 'Switch' },
    Characteristic: {
      On: 'On',
      ConfiguredName: 'ConfiguredName',
      Active: { ACTIVE: 1, INACTIVE: 0 },
      CurrentHeaterCoolerState: { INACTIVE: 0, IDLE: 1, HEATING: 2, COOLING: 3 },
      TargetHeaterCoolerState: { AUTO: 0, HEAT: 1, COOL: 2 },
    },
    config: {
      devices: [{ id: device.id, ac_energy_save: true, ac_temperature_unit: 'C' }],
    },
    ThinQ: { thinq1DeviceControl, deviceControl },
  };
  ac.logger = { debug: jest.fn(), error: jest.fn(), warn: jest.fn() };
  ac.energySaveModeModels = ['WINF_056905', 'RAC_056905'];
  ac.serviceEnergySaveMode = energySaveCharacteristic;
  ac.service = { updateCharacteristic: jest.fn() };
  ac.updateAccessoryCharacteristic = jest.fn();
  ac.setTargetState = jest.fn();
  ac.currentTargetState = 2;

  return {
    ac,
    device,
    thinq1DeviceControl,
    deviceControl,
    energySaveCharacteristic,
    energySaveSwitch,
    buttonCharacteristic,
  };
}

describe('readAirConditionerState', () => {
  test('normalizes ThinQ snapshot values into HomeKit state', () => {
    const status = readAirConditionerState({
      'airState.operation': '1',
      'airState.opMode': '4',
      'airState.humidity.current': '455',
      'airState.tempState.current': '25',
      'airState.tempState.target': 24,
      'airState.quality.sensorMon': 0,
      'airState.quality.overall': '2',
      'airState.quality.PM2': '8',
      'airState.quality.PM10': 12,
      'airState.windStrength': '4',
      'airState.wDir.vStep': 100,
      'airState.wDir.hStep': 0,
      'airState.lightingState.displayControl': 'ON',
      'airState.energy.onCurrent': '1234',
    }, createDevice(), baseConfig, logger);

    expect(status.opMode).toBe(4);
    expect(status.isPowerOn).toBe(true);
    expect(status.currentRelativeHumidity).toBe(45.5);
    expect(status.currentTemperature).toBe(25);
    expect(status.targetTemperature).toBe(24);
    expect(status.airQuality).toEqual({
      isOn: true,
      overall: 2,
      PM2: 8,
      PM10: 12,
    });
    expect(status.windStrength).toBe(3);
    expect(status.isWindStrengthAuto).toBe(false);
    expect(status.isSwingOn).toBe(true);
    expect(status.isLightOn).toBe(true);
    expect(status.currentConsumption).toBe(12.34);
    expect(status.type).toBe(ACModelType.RAC);
  });

  test('uses safe defaults when snapshot data is missing', () => {
    const status = readAirConditionerState(undefined, createDevice(), baseConfig, logger);

    expect(status.opMode).toBe(0);
    expect(status.isPowerOn).toBe(false);
    expect(status.currentRelativeHumidity).toBe(0);
    expect(status.currentTemperature).toBe(0);
    expect(status.targetTemperature).toBe(0);
    expect(status.airQuality).toBeNull();
    expect(status.windStrength).toBe(5);
    expect(status.isWindStrengthAuto).toBe(false);
    expect(status.isSwingOn).toBe(false);
    expect(status.isLightOn).toBe(false);
    expect(status.currentConsumption).toBe(0);
  });

  test('detects automatic fan speed', () => {
    const status = readAirConditionerState({
      'airState.windStrength': FAN_SPEED_AUTO,
    }, createDevice(), baseConfig, logger);

    expect(status.windStrength).toBe(5);
    expect(status.isWindStrengthAuto).toBe(true);
  });

  test('falls back to RAC model type when device metadata is incomplete', () => {
    const device = {
      deviceModel: {
        data: {},
      },
    } as unknown as Device;
    const status = readAirConditionerState({}, device, baseConfig, logger);

    expect(status.type).toBe(ACModelType.RAC);
  });

  test('exposes the same state through the compatibility status wrapper', () => {
    const status = new ACStatus({
      'airState.operation': 1,
      'airState.opMode': 4,
      'airState.humidity.current': 55,
      'airState.tempState.current': 23,
      'airState.tempState.target': 22,
      'airState.windStrength': 6,
      'airState.wDir.vStep': 0,
      'airState.wDir.hStep': 100,
      'airState.lightingState.displayControl': 0,
      'airState.energy.onCurrent': 500,
    }, createDevice(ACModelType.AWHP), baseConfig, logger);

    expect(status.opMode).toBe(4);
    expect(status.isPowerOn).toBe(true);
    expect(status.currentRelativeHumidity).toBe(55);
    expect(status.currentTemperature).toBe(23);
    expect(status.targetTemperature).toBe(22);
    expect(status.windStrength).toBe(5);
    expect(status.isSwingOn).toBe(true);
    expect(status.isLightOn).toBe(false);
    expect(status.currentConsumption).toBe(5);
    expect(status.type).toBe(ACModelType.AWHP);
  });
});

describe('AirConditioner command mapping', () => {
  const targetHeaterCoolerState = {
    AUTO: 0,
    HEAT: 1,
    COOL: 2,
  };

  const currentHeaterCoolerState = {
    INACTIVE: 0,
    IDLE: 1,
    HEATING: 2,
    COOLING: 3,
  };

  const targetFanState = {
    AUTO: 0,
    MANUAL: 1,
  };

  const active = {
    ACTIVE: 1,
    INACTIVE: 0,
  };

  const swingMode = {
    SWING_ENABLED: 1,
    SWING_DISABLED: 0,
  };

  test('maps HomeKit target states to LG operation modes', () => {
    expect(targetOpModeFromHomeKit(0, 99, targetHeaterCoolerState)).toBe(6);
    expect(targetOpModeFromHomeKit(1, 99, targetHeaterCoolerState)).toBe(4);
    expect(targetOpModeFromHomeKit(2, 99, targetHeaterCoolerState)).toBe(0);
    expect(targetOpModeFromHomeKit(7, 99, targetHeaterCoolerState)).toBe(99);
  });

  test('maps AC mode config to target heater/cooler setup', () => {
    expect(targetHeaterCoolerSetupForConfig('BOTH', targetHeaterCoolerState)).toEqual({
      validValues: [0, 2, 1],
      initialValue: 2,
    });

    expect(targetHeaterCoolerSetupForConfig('COOLING', targetHeaterCoolerState)).toEqual({
      validValues: [2],
      initialValue: 2,
    });

    expect(targetHeaterCoolerSetupForConfig('HEATING', targetHeaterCoolerState)).toEqual({
      validValues: [1],
      initialValue: 1,
    });

    expect(targetHeaterCoolerSetupForConfig('UNKNOWN', targetHeaterCoolerState)).toBeNull();
  });

  test('maps service setup props for temperature ranges and fan rotation speed', () => {
    expect(temperatureRangePropsFromRange({
      min: 16,
      max: 30,
      step: 0.5,
    } as any, temperature => temperature + 1)).toEqual({
      minValue: 17,
      maxValue: 31,
      minStep: 0.5,
    });

    expect(temperatureRangePropsFromRange({
      min: 16,
      max: 30,
      step: 0,
    } as any, temperature => temperature)).toEqual({
      minValue: 16,
      maxValue: 30,
      minStep: 0.01,
    });

    expect(temperatureRangePropsFromRange(null, temperature => temperature)).toBeNull();
    expect(fanRotationSpeedProps()).toEqual({
      minValue: 0,
      maxValue: 5,
      minStep: 1,
    });
  });

  test('maps LG operation state to HomeKit heater/cooler characteristic updates', () => {
    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: false,
      opMode: 0,
      currentTemperature: 24,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toEqual({
      currentState: 0,
    });

    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 0,
      currentTemperature: 24,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toEqual({
      currentState: 3,
      targetState: 2,
    });

    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 4,
      currentTemperature: 20,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toEqual({
      currentState: 2,
      targetState: 1,
    });
  });

  test('maps active ThinQ1 Energy Saver to IDLE and off state to INACTIVE', () => {
    const activeUpdate = heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 8,
      currentTemperature: 22,
      targetTemperature: 23,
    }, currentHeaterCoolerState, targetHeaterCoolerState, true);
    const offUpdate = heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: false,
      opMode: 8,
      currentTemperature: 22,
      targetTemperature: 23,
    }, currentHeaterCoolerState, targetHeaterCoolerState, true);

    expect(activeUpdate).toEqual({ currentState: currentHeaterCoolerState.IDLE });
    expect(offUpdate).toEqual({ currentState: currentHeaterCoolerState.INACTIVE });
  });

  test('maps auto mode to heating or cooling based on temperature delta', () => {
    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 6,
      currentTemperature: 20,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toEqual({
      currentState: 2,
      targetState: 1,
    });

    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 6,
      currentTemperature: 24,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toEqual({
      currentState: 3,
      targetState: 2,
    });

    expect(heaterCoolerCharacteristicUpdateFromState({
      isPowerOn: true,
      opMode: 2,
      currentTemperature: 24,
      targetTemperature: 22,
    }, currentHeaterCoolerState, targetHeaterCoolerState)).toBeNull();
  });

  test('maps HomeKit fan target state to LG wind strength', () => {
    expect(windStrengthFromTargetFanState(0, targetFanState)).toBe(FAN_SPEED_AUTO);
    expect(windStrengthFromTargetFanState(1, targetFanState)).toBe(6);
  });

  test('maps state to primary fan-service characteristic updates', () => {
    expect(fanCharacteristicUpdateFromState({
      windStrength: 50,
      isSwingOn: true,
    }, swingMode)).toEqual({
      rotationSpeed: 50,
      swingMode: 1,
    });

    expect(fanCharacteristicUpdateFromState({
      windStrength: 5,
      isSwingOn: false,
    }, swingMode)).toEqual({
      rotationSpeed: 5,
      swingMode: 0,
    });
  });

  test('maps state to FanV2 characteristic updates', () => {
    expect(fanV2CharacteristicUpdateFromState({
      isPowerOn: true,
      isSwingOn: true,
      windStrength: 50,
      isWindStrengthAuto: false,
    }, active, targetFanState, swingMode)).toEqual({
      active: 1,
      targetFanState: 1,
      rotationSpeed: 50,
      swingMode: 1,
    });

    expect(fanV2CharacteristicUpdateFromState({
      isPowerOn: false,
      isSwingOn: false,
      windStrength: 5,
      isWindStrengthAuto: true,
    }, active, targetFanState, swingMode)).toEqual({
      active: 0,
      targetFanState: 0,
      swingMode: 0,
    });
  });

  test('maps HomeKit rotation speed to LG wind strength', () => {
    // each HomeKit step maps 1:1 onto an LG fan speed
    expect(windStrengthFromRotationSpeed(1)).toBe(2);
    expect(windStrengthFromRotationSpeed(2)).toBe(3);
    expect(windStrengthFromRotationSpeed(3)).toBe(4);
    expect(windStrengthFromRotationSpeed(4)).toBe(5);
    expect(windStrengthFromRotationSpeed(5)).toBe(6);
    // out-of-range values clamp to the nearest valid speed
    expect(windStrengthFromRotationSpeed(9)).toBe(6);
    expect(windStrengthFromRotationSpeed(0)).toBe(2);
    expect(windStrengthFromRotationSpeed('not-a-number')).toBeNull();
  });

  test('builds swing command payloads for supported swing modes', () => {
    expect(swingCommandsForMode(true, 'BOTH')).toEqual([{
      payload: {
        dataKey: null,
        dataValue: null,
        dataSetList: {
          'airState.wDir.vStep': '100',
          'airState.wDir.hStep': '100',
        },
        dataGetList: null,
      },
      command: 'Set',
      ctrlKey: 'favoriteCtrl',
      snapshotUpdates: {
        'airState.wDir.vStep': '100',
        'airState.wDir.hStep': '100',
      },
    }]);

    expect(swingCommandsForMode(false, 'VERTICAL')).toEqual([{
      payload: {
        dataKey: 'airState.wDir.vStep',
        dataValue: '0',
      },
      snapshotUpdates: {
        'airState.wDir.vStep': '0',
      },
    }]);

    expect(swingCommandsForMode(true, 'HORIZONTAL')).toEqual([{
      payload: {
        dataKey: 'airState.wDir.hStep',
        dataValue: '100',
      },
      snapshotUpdates: {
        'airState.wDir.hStep': '100',
      },
    }]);

    expect(swingCommandsForMode(true, 'DISABLED')).toEqual([]);
    expect(swingCommandsForMode(true, 'NONE')).toEqual([]);
    expect(isSwingModeEnabled('BOTH')).toBe(true);
    expect(isSwingModeEnabled('NONE')).toBe(false);
  });

  test('maps feature-toggle snapshot values only when enabled and supported', () => {
    const snapshot = {
      'airState.wMode.jet': 1,
      'airState.powerSave.basic': 0,
    };

    expect(featureToggleValue(snapshot, 'airState.wMode.jet')).toBe(true);
    expect(featureToggleValue(snapshot, 'airState.powerSave.basic')).toBe(false);
    expect(featureToggleValue(snapshot, 'airState.wMode.jet', false)).toBeUndefined();
    expect(modelFeatureToggleValue(snapshot, 'airState.wMode.jet', 'RAC_056905', ['RAC_056905'])).toBe(true);
    expect(modelFeatureToggleValue(snapshot, 'airState.wMode.jet', 'OTHER_MODEL', ['RAC_056905'])).toBeUndefined();
    expect(modelFeatureToggleValue(snapshot, 'airState.wMode.jet', 'RAC_056905', ['RAC_056905'], false)).toBeUndefined();
  });

  test('builds cool-mode-only feature commands', () => {
    expect(coolModeFeatureCommandFromState({
      isPowerOn: true,
      opMode: 0,
    }, true, 'airState.wMode.jet')).toEqual({
      payload: {
        dataKey: 'airState.wMode.jet',
        dataValue: 1,
      },
      snapshotUpdates: {
        'airState.wMode.jet': 1,
      },
    });

    expect(coolModeFeatureCommandFromState({
      isPowerOn: true,
      opMode: 0,
    }, false, 'airState.powerSave.basic')).toEqual({
      payload: {
        dataKey: 'airState.powerSave.basic',
        dataValue: 0,
      },
      snapshotUpdates: {
        'airState.powerSave.basic': 0,
      },
    });

    expect(coolModeFeatureCommandFromState({
      isPowerOn: false,
      opMode: 0,
    }, true, 'airState.wMode.jet')).toBeNull();

    expect(coolModeFeatureCommandFromState({
      isPowerOn: true,
      opMode: 4,
    }, true, 'airState.wMode.jet')).toBeNull();
  });

  test('builds temperature keepalive commands only for online devices', () => {
    const expectedCommand = {
      deviceId: 'ac-id',
      payload: {
        dataKey: 'airState.mon.timeout',
        dataValue: '70',
      },
      command: 'Set',
      ctrlKey: 'allEventEnable',
      ctrlPath: 'control',
    };

    expect(temperatureKeepAliveCommandForDevice({
      id: 'ac-id',
      online: true,
    } as Device)).toEqual(expectedCommand);

    expect(temperatureKeepAliveCommandForDevice({
      id: 'ac-id',
    } as Device)).toEqual(expectedCommand);

    expect(temperatureKeepAliveCommandForDevice({
      id: 'ac-id',
      online: false,
    } as Device)).toBeNull();

    expect(temperatureKeepAliveCommandForDevice({
      id: 'ac-id',
      online: true,
      platform: 'thinq1',
    } as Device)).toBeNull();

    expect(temperatureKeepAliveCommandForDevice({
      id: 'ac-id',
      online: true,
      platform: 'thinq2',
    } as Device)).toEqual(expectedCommand);

    expect(isDeviceOnlineForHomeKit({ online: true } as Device)).toBe(true);
    expect(isDeviceOnlineForHomeKit({ online: undefined } as Device)).toBe(true);
    expect(isDeviceOnlineForHomeKit({ online: false } as Device)).toBe(false);
  });

  test('maps air-quality state to optional characteristic updates', () => {
    expect(airQualityCharacteristicUpdateFromState({
      airQuality: {
        isOn: true,
        overall: 2,
        PM2: 8,
        PM10: 12,
      },
    })).toEqual({
      airQuality: 2,
      PM2: 8,
      PM10: 12,
    });

    expect(airQualityCharacteristicUpdateFromState({
      airQuality: {
        isOn: true,
        overall: 1,
        PM2: 0,
        PM10: 0,
      },
    })).toEqual({
      airQuality: 1,
    });

    expect(airQualityCharacteristicUpdateFromState({
      airQuality: {
        isOn: false,
        overall: 1,
        PM2: 8,
        PM10: 12,
      },
    })).toBeNull();
    expect(airQualityCharacteristicUpdateFromState({ airQuality: null })).toBeNull();
    expect(airQualityCharacteristicUpdateFromState({
      airQuality: {
        isOn: true,
        overall: 1,
        PM2: 8,
        PM10: 12,
      },
    }, false)).toBeNull();
  });

  test('maps temperature and humidity sensor updates only when configured', () => {
    expect(temperatureSensorCharacteristicUpdateFromState({
      currentTemperature: 23,
      isPowerOn: true,
    })).toEqual({
      value: 23,
      statusActive: true,
    });

    expect(humiditySensorCharacteristicUpdateFromState({
      currentRelativeHumidity: 45.5,
      isPowerOn: false,
    })).toEqual({
      value: 45.5,
      statusActive: false,
    });

    expect(temperatureSensorCharacteristicUpdateFromState({
      currentTemperature: 23,
      isPowerOn: true,
    }, false)).toBeNull();

    expect(humiditySensorCharacteristicUpdateFromState({
      currentRelativeHumidity: 45.5,
      isPowerOn: true,
    }, false)).toBeNull();
  });

  test('maps current heater/cooler state to threshold temperature updates', () => {
    expect(thresholdTemperatureUpdateFromState(22, 2, currentHeaterCoolerState)).toEqual({
      heatingThresholdTemperature: 22,
    });

    expect(thresholdTemperatureUpdateFromState(24, 3, currentHeaterCoolerState)).toEqual({
      coolingThresholdTemperature: 24,
    });

    expect(thresholdTemperatureUpdateFromState(24, 0, currentHeaterCoolerState)).toBeNull();
    expect(thresholdTemperatureUpdateFromState(24, 1, currentHeaterCoolerState)).toBeNull();
  });
});

describe('modeButtonsFromConfig', () => {
  test('keeps buttons with a name and a mode, accepting the mode as a number or a string', () => {
    expect(modeButtonsFromConfig([
      { name: 'Dry mode', op_mode: 1 },
      { name: ' Fan mode ', op_mode: '2' },
    ])).toEqual([
      { name: 'Dry mode', opMode: 1 },
      { name: 'Fan mode', opMode: 2 },
    ]);
  });

  test('skips the empty row the settings form adds, and incomplete rows', () => {
    expect(modeButtonsFromConfig([
      {},
      { name: '', op_mode: 0 },
      { name: 'No mode' },
      { name: 'Empty mode', op_mode: '' },
      { name: 'Bad mode', op_mode: 'cool' },
      null,
      { name: 'Cool', op_mode: 0 },
    ])).toEqual([{ name: 'Cool', opMode: 0 }]);
  });

  test('returns no buttons when the setting is missing', () => {
    expect(modeButtonsFromConfig(undefined)).toEqual([]);
  });

  test('accepts ThinQ1 Energy Saver mode 8', () => {
    expect(modeButtonsFromConfig([
      { name: 'Energy Saver', op_mode: 8 },
    ])).toEqual([{ name: 'Energy Saver', opMode: 8 }]);
  });
});

describe('ThinQ1 Energy Saver', () => {
  test('creates the native switch for a matching ThinQ1 model with ac_energy_save enabled', () => {
    const harness = createAirConditionerHarness('thinq1', {});

    harness.ac.setupEnergySaveService(harness.device, harness.ac.accessory);

    expect(harness.ac.accessory.addService).toHaveBeenCalledWith('Switch', 'Energy save', 'Energy save');
    expect(harness.energySaveSwitch.getCharacteristic).toHaveBeenCalled();
  });

  test('sets OpMode 8 and returns to Cool with OpMode 0', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': true,
      'airState.opMode': 0,
    });

    await harness.ac.setEnergySaveActive(true);
    await harness.ac.setEnergySaveActive(false);

    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(1, harness.device, 'OpMode', 8);
    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(2, harness.device, 'OpMode', 0);
    expect(harness.device.snapshot['airState.opMode']).toBe(0);
  });

  test('powers on and updates HomeKit state when ThinQ1 Active is turned on', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });

    await harness.ac.setActive(true);

    expect(harness.thinq1DeviceControl).toHaveBeenCalledWith(harness.device, 'Operation', '1');
    expect(harness.device.snapshot['airState.operation']).toBe(1);
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.Active,
      harness.ac.platform.Characteristic.Active.ACTIVE,
    );
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState,
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState.IDLE,
    );
  });

  test('updates operation mode snapshot and HomeKit state for ThinQ1 target-state changes', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': true,
      'airState.opMode': 8,
    });
    harness.ac.setTargetState = AirConditioner.prototype.setTargetState.bind(harness.ac);
    harness.ac.updateAccessoryCharacteristic.mockImplementation(() => harness.ac.updateAccessoryStateCharacteristics());

    await harness.ac.setTargetState(harness.ac.platform.Characteristic.TargetHeaterCoolerState.COOL);

    expect(harness.thinq1DeviceControl).toHaveBeenCalledWith(harness.device, 'OpMode', 0);
    expect(harness.device.snapshot['airState.opMode']).toBe(0);
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState,
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState.COOLING,
    );
  });

  test('serializes concurrent ThinQ1 power and operation-mode commands', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });
    let resolvePowerCommand!: (response: { returnCd: string }) => void;
    harness.thinq1DeviceControl.mockImplementationOnce(() => new Promise(resolve => {
      resolvePowerCommand = resolve;
    }));

    const powerCommand = harness.ac.setActive(true);
    const modeCommand = harness.ac.setOpMode(harness.device.id, 0);
    await Promise.resolve();

    expect(harness.thinq1DeviceControl).toHaveBeenCalledTimes(1);
    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(1, harness.device, 'Operation', '1');

    resolvePowerCommand({ returnCd: '0000' });
    await Promise.all([powerCommand, modeCommand]);

    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(2, harness.device, 'OpMode', 0);
    expect(harness.device.snapshot['airState.operation']).toBe(1);
    expect(harness.device.snapshot['airState.opMode']).toBe(0);
  });

  test('does not optimistically update ThinQ1 Active when command acknowledgement fails', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });
    harness.thinq1DeviceControl.mockResolvedValueOnce({ returnCd: '0101' });

    await harness.ac.setActive(true);

    expect(harness.device.snapshot['airState.operation']).toBe(false);
    expect(harness.ac.service.updateCharacteristic).not.toHaveBeenCalled();
    expect(harness.ac.logger.warn).toHaveBeenCalled();
  });

  test('turns the ThinQ1 AC on before setting Energy Saver when it was powered off', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 0,
    });

    await harness.ac.setEnergySaveActive(true);

    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(1, harness.device, 'Operation', '1');
    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(2, harness.device, 'OpMode', 8);
    expect(harness.device.snapshot['airState.operation']).toBe(1);
    expect(harness.device.snapshot['airState.opMode']).toBe(8);
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState,
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState.IDLE,
    );
  });

  test('reports off when powered off with stale OpMode 8, and on when active in OpMode 8', () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });

    harness.ac.updateAccessoryenergySaveModeModelsCharacteristic();
    expect(harness.energySaveCharacteristic.updateCharacteristic).toHaveBeenLastCalledWith('On', false);

    harness.device.snapshot['airState.operation'] = true;
    harness.ac.updateAccessoryenergySaveModeModelsCharacteristic();
    expect(harness.energySaveCharacteristic.updateCharacteristic).toHaveBeenLastCalledWith('On', true);
  });

  test('updates Active and CurrentHeaterCoolerState correctly when OpMode 8 is stale or active', () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });

    harness.ac.updateAccessoryActiveCharacteristic();
    harness.ac.updateAccessoryStateCharacteristics();
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.Active,
      harness.ac.platform.Characteristic.Active.INACTIVE,
    );
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState,
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState.INACTIVE,
    );

    harness.ac.service.updateCharacteristic.mockClear();
    harness.device.snapshot['airState.operation'] = true;
    harness.ac.updateAccessoryActiveCharacteristic();
    harness.ac.updateAccessoryStateCharacteristics();
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.Active,
      harness.ac.platform.Characteristic.Active.ACTIVE,
    );
    expect(harness.ac.service.updateCharacteristic).toHaveBeenCalledWith(
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState,
      harness.ac.platform.Characteristic.CurrentHeaterCoolerState.IDLE,
    );
  });

  test('custom mode button uses OpMode 8 and returns to Cool when released', async () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': true,
      'airState.opMode': 0,
    });

    await harness.ac.handleButtonOpmode(true, 8);
    await harness.ac.handleButtonOpmode(false, 8);

    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(1, harness.device, 'OpMode', 8);
    expect(harness.thinq1DeviceControl).toHaveBeenNthCalledWith(2, harness.device, 'OpMode', 0);
  });

  test('custom Energy Saver button reads off when the AC is powered off', () => {
    const harness = createAirConditionerHarness('thinq1', {
      'airState.operation': false,
      'airState.opMode': 8,
    });
    harness.ac.serviceLabelButtons = { addLinkedService: jest.fn() };

    harness.ac.setupButtonOpmode(harness.device, 'Energy Saver', 8);

    const onGet = harness.buttonCharacteristic.onGet.mock.calls[0][0] as () => boolean;
    expect(onGet()).toBe(false);
    harness.device.snapshot['airState.operation'] = true;
    expect(onGet()).toBe(true);
  });
});

test('ThinQ2 Energy Saver retains its existing power-save control', async () => {
  const harness = createAirConditionerHarness('thinq2', {
    'airState.operation': true,
    'airState.opMode': 0,
    'airState.powerSave.basic': 0,
  }, 'RAC_056905');

  await harness.ac.setEnergySaveActive(true);

  expect(harness.deviceControl).toHaveBeenCalledWith('device-1', {
    dataKey: 'airState.powerSave.basic',
    dataValue: 1,
  });
  expect(harness.thinq1DeviceControl).not.toHaveBeenCalled();
});
