// Independent Worker availability check. Install by running installGymOsWorkerWatchdog once.
var GYMOS_WATCHDOG_URL = 'https://fitness-world-gymos-api.unisexgymfitnessworld.workers.dev/health';
var GYMOS_WATCHDOG_EMAIL = 'digimartrix26@gmail.com';

function checkGymOsWorkerHealth() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var properties = PropertiesService.getScriptProperties();
    var failures = Number(properties.getProperty('GYMOS_WATCHDOG_FAILURES') || '0');
    var state = properties.getProperty('GYMOS_WATCHDOG_STATE') || 'up';
    var problem = '';
    try {
      var response = UrlFetchApp.fetch(GYMOS_WATCHDOG_URL, {
        method: 'get',
        muteHttpExceptions: true,
        followRedirects: false
      });
      if (response.getResponseCode() !== 200) {
        problem = 'HTTP ' + response.getResponseCode();
      } else {
        var body = JSON.parse(response.getContentText());
        if (body.status !== 'ok' || body.runtime !== 'cloudflare-worker') {
          problem = 'Unexpected health response';
        }
      }
    } catch (error) {
      problem = 'Health request failed: ' + String(error).slice(0, 200);
    }

    if (problem) {
      failures += 1;
      properties.setProperty('GYMOS_WATCHDOG_FAILURES', String(failures));
      if (failures >= 2 && state !== 'down') {
        MailApp.sendEmail({
          to: GYMOS_WATCHDOG_EMAIL,
          subject: '[GymOS] Cloudflare Worker unavailable',
          body: 'The independent Worker health check failed twice.\n\nEndpoint: ' +
            GYMOS_WATCHDOG_URL + '\nLatest result: ' + problem +
            '\nDetected at: ' + new Date().toISOString() +
            '\n\nCheck Cloudflare Worker status and the GymOS developer console.'
        });
        properties.setProperty('GYMOS_WATCHDOG_STATE', 'down');
      }
      return;
    }

    properties.setProperty('GYMOS_WATCHDOG_FAILURES', '0');
    if (state === 'down') {
      MailApp.sendEmail({
        to: GYMOS_WATCHDOG_EMAIL,
        subject: '[GymOS] Cloudflare Worker recovered',
        body: 'The independent Worker health check is healthy again.\n\nEndpoint: ' +
          GYMOS_WATCHDOG_URL + '\nRecovered at: ' + new Date().toISOString()
      });
      properties.setProperty('GYMOS_WATCHDOG_STATE', 'up');
    }
  } finally {
    lock.releaseLock();
  }
}

function installGymOsWorkerWatchdog() {
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'checkGymOsWorkerHealth') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger('checkGymOsWorkerHealth').timeBased().everyMinutes(5).create();
  checkGymOsWorkerHealth();
}

function testGymOsDeveloperAlert() {
  MailApp.sendEmail({
    to: GYMOS_WATCHDOG_EMAIL,
    subject: '[GymOS] Developer alert test',
    body: 'GymOS independent Worker monitoring test. This confirms the Apps Script alert sender can submit an email to the developer address. Sent at: ' + new Date().toISOString()
  });
}
