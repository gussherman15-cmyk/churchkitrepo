'use strict';
const os = require('node:os');
const {isIPv4} = require('node:net');

function privateIP(ip) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

function rank(name) {
  if (/virtual|vethernet|hyper-v|vmware|vbox|docker|wsl|vpn|tap|tunnel|tailscale|zerotier|loopback/i.test(name)) return 2;
  return /wi.fi|wireless|ethernet|wlan/i.test(name) ? 0 : 1;
}

function privateNetworks() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => (entries || [])
    .filter(x => !x.internal && privateIP(x.address))
    .map(({address, netmask}) => ({name, address, netmask})))
    .sort((a, b) => rank(a.name) - rank(b.name));
}

function onSubnet(remote, {address, netmask}) {
  if (!privateIP(remote) || !privateIP(address) || !isIPv4(netmask)) return false;
  const local = address.split('.'), mask = netmask.split('.');
  return remote.split('.').every((octet, i) => (octet & mask[i]) === (local[i] & mask[i]));
}

module.exports = {privateIP, privateNetworks, onSubnet};
