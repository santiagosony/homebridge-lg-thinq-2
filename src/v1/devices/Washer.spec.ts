import { describe, expect, test } from '@jest/globals';
import WasherDryer from '../../devices/WasherDryer.js';
import Washer from './Washer.js';

const isActive = (prototype: object, state: string) => {
  const device = Object.create(prototype);
  device.accessory = {
    context: { device: { snapshot: { washerDryer: { state } }, deviceModel: { lookupMonitorName: () => null } } },
  };
  return device.isActive;
};

describe('Washer active state', () => {
  test('follows the power state on ThinQ1, where Active switches power', () => {
    expect(isActive(Washer.prototype, 'INITIAL')).toBe(true);
    expect(isActive(Washer.prototype, 'POWEROFF')).toBe(false);
  });

  test('follows the cycle on ThinQ2', () => {
    expect(isActive(WasherDryer.prototype, 'INITIAL')).toBe(false);
    expect(isActive(WasherDryer.prototype, 'RUNNING')).toBe(true);
  });
});
