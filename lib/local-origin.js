function isLocalHost(host) {
  if (typeof host !== 'string') return false;

  try {
    const hostname = new URL(`http://${host}`).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function allowsLocalOrigin(origin, host) {
  if (!isLocalHost(host)) return false;
  if (!origin) return true;

  try {
    const originUrl = new URL(origin);
    return originUrl.protocol === 'http:' &&
      isLocalHost(originUrl.host) &&
      originUrl.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

module.exports = { allowsLocalOrigin };
