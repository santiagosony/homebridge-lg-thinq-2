import { DeviceModel, RangeValue } from '../../lib/DeviceModel.js';
import { lookupEnum } from '../helper.js';

export enum ACOperation {
  OFF = '@AC_MAIN_OPERATION_OFF_W',
  /** This one seems to mean "on" ? */
  RIGHT_ON = '@AC_MAIN_OPERATION_RIGHT_ON_W',
  LEFT_ON = '@AC_MAIN_OPERATION_LEFT_ON_W',
  ALL_ON = '@AC_MAIN_OPERATION_ALL_ON_W',
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    return undefined;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export default function AirState(
  deviceModel: DeviceModel,
  decodedMonitor: any,
  previousSnapshot?: Record<string, unknown> | null,
) {
  const operation = decodedMonitor.Operation;
  const hasOperation = operation !== undefined && operation !== null
    && (typeof operation !== 'string' || operation.trim() !== '');
  const isOperationOff = operation === false || operation === 0 || operation === '0';
  const operationNumber = finiteNumber(operation);
  const isExplicitOperationOn = operation === true
    || operationNumber === 1
    || operationNumber === 256
    || operationNumber === 257;
  const previousOperation = previousSnapshot?.['airState.operation'];
  const opMode = finiteNumber(decodedMonitor.OpMode) ?? finiteNumber(previousSnapshot?.['airState.opMode']) ?? 0;
  const targetTemperatureRange = deviceModel.value('TempCfg') as RangeValue | null;
  const reportedTargetTemperature = finiteNumber(decodedMonitor.TempCfg);
  const targetTemperature = reportedTargetTemperature === undefined
    ? finiteNumber(previousSnapshot?.['airState.tempState.target'])
      ?? finiteNumber(deviceModel.data.Value?.TempCfg?.default) ?? 0
    : targetTemperatureRange
      ? Math.max(reportedTargetTemperature, targetTemperatureRange.min)
      : reportedTargetTemperature;
  const windStrength = finiteNumber(decodedMonitor.WindStrength) ?? finiteNumber(previousSnapshot?.['airState.windStrength']) ?? 0;
  const currentTemperatureRange = deviceModel.value('TempCur') as RangeValue | null;
  const parsedCurrentTemperature = parseFloat(decodedMonitor.TempCur || '0') as number;
  const previousCurrentTemperature = previousSnapshot?.['airState.tempState.current'];
  const isInvalidCurrentTemperature = !Number.isFinite(parsedCurrentTemperature)
    || parsedCurrentTemperature <= 0
    || (!!currentTemperatureRange && parsedCurrentTemperature < currentTemperatureRange.min);
  const preservePreviousCurrentTemperature = isInvalidCurrentTemperature
    && typeof previousCurrentTemperature === 'number'
    && Number.isFinite(previousCurrentTemperature)
    && previousCurrentTemperature > 0;
  const currentTemperature = preservePreviousCurrentTemperature
    ? previousCurrentTemperature as number
    : currentTemperatureRange
      ? Math.max(parsedCurrentTemperature, currentTemperatureRange.min)
      : parsedCurrentTemperature;

  const airState: Record<string, any> = {
    'airState.opMode': opMode,
    'airState.operation': hasOperation
      ? !isOperationOff && (isExplicitOperationOn || lookupEnum(deviceModel, decodedMonitor, 'Operation') !== ACOperation.OFF)
      : typeof previousOperation === 'boolean' ? previousOperation : false,
    'airState.tempState.current': currentTemperature,
    'airState.tempState.target': targetTemperature,
    'airState.windStrength': windStrength,
    'airState.wDir.vStep': parseInt(decodedMonitor.WDirVStep || '0') as number,
    'airState.wDir.hStep': parseInt(decodedMonitor.WDirHStep || '0') as number,
    'airState.circulate.rotate': parseInt(decodedMonitor.CirculateDir),
    'airState.lightingState.signal': parseInt(decodedMonitor.SignalLighting),
    'airState.quality.overall': 0,
    'airState.quality.sensorMon': 0,
    'airState.quality.PM1': 0,
    'airState.energy.onCurrent': 0,
  };

  if (decodedMonitor.TotalAirPolution) {
    airState['airState.quality.overall'] = parseInt(decodedMonitor.TotalAirPolution);
  }

  if (decodedMonitor.SensorMon) {
    airState['airState.quality.sensorMon'] = parseInt(decodedMonitor.SensorMon);
  }

  if (decodedMonitor.SensorPM1) {
    airState['airState.quality.PM1'] = parseInt(decodedMonitor.SensorPM1);
  }

  if (decodedMonitor.SensorPM2) {
    airState['airState.quality.PM2'] = parseInt(decodedMonitor.SensorPM2);
  }

  if (decodedMonitor.SensorPM10) {
    airState['airState.quality.PM10'] = parseInt(decodedMonitor.SensorPM10);
  }

  if (decodedMonitor.Jet) {
    airState['airState.wMode.jet'] = parseInt(decodedMonitor.Jet);
  }

  if (decodedMonitor.SensorHumidity) {
    airState['airState.humidity.current'] = parseInt(decodedMonitor.SensorHumidity);
  }

  return airState;
}
