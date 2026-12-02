import { describe, expect, it } from 'vitest';
import { inferDeviceClass, lookupVendor } from '../src/shared/oui';

describe('MAC OUI Vendor & Device Fingerprinting', () => {
  it('resolves known hardware vendors and detects randomized privacy MACs', () => {
    expect(lookupVendor('60:CF:84:44:C5:80')).toBe('ASUS');
    expect(lookupVendor('00:15:5D:E3:CF:68')).toBe('Microsoft Hyper-V');
    expect(lookupVendor('2C:33:58:2F:8D:BB')).toBe('Intel');
    expect(lookupVendor('90:09:D0:80:79:FF')).toBe('Synology');
    // Locally administered bit (0x02) set in 0x7E
    expect(lookupVendor('7E:B8:8D:46:24:70')).toBe('Randomized / Private MAC');
  });

  it('classifies devices from multi-protocol signals', () => {
    expect(inferDeviceClass({ ip: '192.168.50.1', isGateway: true }).deviceClass).toBe('router');
    expect(inferDeviceClass({ ip: '10.99.100.1', vendor: 'Synology' }).deviceClass).toBe('nas');
    expect(inferDeviceClass({ ip: '172.29.118.206', vendor: 'Microsoft Hyper-V' }).deviceClass).toBe('vm');
    expect(
      inferDeviceClass({
        ip: '192.168.50.50',
        ports: [{ port: 3389, protocol: 'tcp', service: 'RDP', open: true }],
      }).deviceClass,
    ).toBe('windows');
    expect(
      inferDeviceClass({
        ip: '100.92.10.2',
        tailscaleOs: 'linux',
      }).deviceClass,
    ).toBe('linux');
  });
});
