// Deploy as a web app executing as the owner. Set HEALTH_MAIL_SECRET in Script Properties.
function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return reply(false);
  try {
    var input = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('HEALTH_MAIL_SECRET');
    if (!secret || typeof input.payload !== 'string' || typeof input.signature !== 'string') return reply(false);
    var bytes = Utilities.computeHmacSha256Signature(input.payload, secret);
    var expected = bytes.map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
    var mismatch = expected.length ^ input.signature.length;
    for (var i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ (input.signature.charCodeAt(i) || 0);
    if (mismatch) return reply(false);
    var message = JSON.parse(input.payload);
    if (!Number.isFinite(message.time) || Math.abs(Date.now() - message.time) > 300000 ||
        !/^[a-zA-Z0-9-]{1,100}$/.test(message.id) ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.to) ||
        typeof message.subject !== 'string' || message.subject.length > 200 ||
        typeof message.text !== 'string' || message.text.length > 4000) return reply(false);
    var cache = CacheService.getScriptCache();
    if (cache.get(message.id)) return reply(true);
    MailApp.sendEmail(message.to, message.subject, message.text);
    cache.put(message.id, 'sent', 21600);
    return reply(true);
  } catch (_) { return reply(false); }
  finally { lock.releaseLock(); }
}
function reply(ok) {
  return ContentService.createTextOutput(JSON.stringify({ok: ok})).setMimeType(ContentService.MimeType.JSON);
}
