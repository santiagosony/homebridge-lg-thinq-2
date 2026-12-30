import { describe, expect, test } from '@jest/globals';
import type { DeviceModel } from '../lib/DeviceModel.js';
import { WasherDryerStatus, readWasherDryerState } from './WasherDryer.js';

const deviceModel = {
  lookupMonitorName: (key: string) => {
    if (key === 'remoteStart') {
      return 'REMOTE_ON';
    }

    if (key === 'doorLock') {
      return 'LOCKED';
    }

    return null;
  },
} as unknown as DeviceModel;

describe('readWasherDryerState', () => {
  test('normalizes ThinQ snapshot values into HomeKit state', () => {
    const status = readWasherDryerState({
      state: 'RUNNING',
      remoteStart: 'REMOTE_ON',
      doorLock: 'LOCKED',
      remainTimeHour: '1',
      remainTimeMinute: 15,
      TCLCount: '40',
    }, deviceModel);

    expect(status.isPowerOn).toBe(true);
    expect(status.isRunning).toBe(true);
    expect(status.isError).toBe(false);
    expect(status.isRemoteStartEnable).toBe(true);
    expect(status.isDoorLocked).toBe(true);
    expect(status.remainDuration).toBe(4500);
    expect(status.TCLCount).toBe(30);
  });

  test('uses safe defaults when snapshot data is missing', () => {
    const status = readWasherDryerState(undefined, deviceModel);

    expect(status.isPowerOn).toBe(false);
    expect(status.isRunning).toBe(false);
    expect(status.isCycleActive).toBe(false);
    expect(status.isError).toBe(false);
    expect(status.isRemoteStartEnable).toBe(false);
    expect(status.isDoorLocked).toBe(false);
    expect(status.remainDuration).toBe(0);
    expect(status.totalDuration).toBe(0);
    expect(status.TCLCount).toBe(0);
  });

  test('reports the full cycle length while a cycle is running', () => {
    const status = readWasherDryerState({
      state: 'DRYING',
      initialTimeHour: '1',
      initialTimeMinute: 18,
      remainTimeHour: 0,
      remainTimeMinute: 54,
    }, deviceModel);

    expect(status.isCycleActive).toBe(true);
    expect(status.remainDuration).toBe(3240);
    expect(status.totalDuration).toBe(4680);
  });

  test('never reports a cycle length shorter than the time left', () => {
    const extended = readWasherDryerState({ state: 'RUNNING', initialTimeMinute: 29, remainTimeHour: 1, remainTimeMinute: 5 }, deviceModel);
    const withoutInitialTime = readWasherDryerState({ state: 'SPINNING', remainTimeMinute: 9 }, deviceModel);

    expect(extended.totalDuration).toBe(3900);
    expect(withoutInitialTime.totalDuration).toBe(540);
  });

  test('keeps a paused cycle active without marking it as running', () => {
    const status = readWasherDryerState({ state: 'PAUSE', initialTimeMinute: 29, remainTimeMinute: 9 }, deviceModel);

    expect(status.isCycleActive).toBe(true);
    expect(status.isRunning).toBe(false);
    expect(status.totalDuration).toBe(1740);
  });

  test.each(['INITIAL', 'END', 'POWEROFF'])('treats %s as no active cycle', (state) => {
    const status = readWasherDryerState({ state, initialTimeHour: 1, initialTimeMinute: 18, remainTimeMinute: 1 }, deviceModel);

    expect(status.isCycleActive).toBe(false);
    expect(status.remainDuration).toBe(0);
    expect(status.totalDuration).toBe(0);
  });

  test('falls back to legacy door-lock values when the model does not map the monitor name', () => {
    const legacyModel = {
      lookupMonitorName: () => null,
    } as unknown as DeviceModel;

    const status = readWasherDryerState({ doorLock: 'DOORLOCK_ON' }, legacyModel);

    expect(status.isDoorLocked).toBe(true);
  });

  test('exposes the same state through the compatibility status wrapper', () => {
    const status = new WasherDryerStatus({
      state: 'RUNNING',
      remoteStart: 'REMOTE_ON',
      doorLock: 'LOCKED',
      initialTimeHour: 3,
      remainTimeHour: 2,
      remainTimeMinute: '5',
      TCLCount: 12,
    }, deviceModel);

    expect(status.isPowerOn).toBe(true);
    expect(status.isRunning).toBe(true);
    expect(status.isError).toBe(false);
    expect(status.isRemoteStartEnable).toBe(true);
    expect(status.isDoorLocked).toBe(true);
    expect(status.remainDuration).toBe(7500);
    expect(status.isCycleActive).toBe(true);
    expect(status.totalDuration).toBe(10800);
    expect(status.TCLCount).toBe(12);
  });
});
