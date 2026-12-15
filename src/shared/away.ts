import { ipInCidr, isValidIpv4 } from './cidr';
import type { HostRecord, NetworkGroup } from './types';

type AdapterRange = Pick<NetworkGroup, 'kind' | 'cidr' | 'interfaceId'>;

/** A network that follows a Windows adapter from range to range, as against one the user typed in. */
function followsAdapter(net: AdapterRange | undefined): net is AdapterRange {
  return Boolean(net && net.interfaceId && (net.kind === 'local' || net.kind === 'virtual') && net.cidr.includes('/'));
}

/**
 * For a device the user adds by hand: the adapter range it was added inside, or '' when it was added outside
 * the range (a device reached through a router) or on a network that has no adapter range.
 */
export function homeRangeFor(ip: string, net: AdapterRange | undefined): string {
  return followsAdapter(net) && isValidIpv4(ip) && ipInCidr(ip, net.cidr) ? net.cidr : '';
}

/**
 * True for a device that belongs to a range its network's adapter is no longer on: the laptop went to another
 * Wi-Fi, or the adapter was renumbered. It cannot answer from here, and whatever does answer at its address is
 * some other device, so it is not probed until the adapter is back on a range that holds it.
 */
export function isHostAway(host: Pick<HostRecord, 'ip' | 'discoveredBy' | 'homeRange'>, net: AdapterRange | undefined): boolean {
  if (!followsAdapter(net) || !isValidIpv4(host.ip) || ipInCidr(host.ip, net.cidr)) return false;
  // Discovery only ever files a device under the range it was found in, so a discovered one outside the
  // range was left behind. One added by hand counts only if it was inside the range when it was added:
  // otherwise the user put it outside on purpose and it stays watched.
  return !host.discoveredBy.includes('manual') || Boolean(host.homeRange);
}
