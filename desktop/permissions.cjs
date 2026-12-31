'use strict';

const otherPermissions = new Set(['clipboard-sanitized-write', 'fullscreen', 'wakeLockScreen']);

function installPermissions(session, origin, controller) {
  function isLocal(url) {
    try {
      const source = new URL(url);
      return source.protocol === 'http:' && source.origin === origin;
    } catch {
      return false;
    }
  }

  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    const trusted = isLocal(details.requestingUrl || wc?.getURL());
    const types = details.mediaTypes;
    const mic = permission === 'media' && wc === controller &&
      types?.length === 1 && types[0] === 'audio';
    callback(trusted && (mic || otherPermissions.has(permission)));
  });

  session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    // Electron serializes the origin as a URL with a trailing slash during
    // enumerateDevices(). Compare origins just as we do for getUserMedia().
    if (permission === 'media') {
      return wc === controller && details.mediaType === 'audio' && isLocal(requestingOrigin);
    }
    return requestingOrigin === origin && otherPermissions.has(permission);
  });
}

module.exports = {installPermissions};
