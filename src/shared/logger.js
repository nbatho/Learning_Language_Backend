export const logger = {
  info(event, fields = {}) {
    console.log(JSON.stringify({ level: 'info', event, time: new Date().toISOString(), ...fields }));
  },
  error(event, fields = {}) {
    console.error(JSON.stringify({ level: 'error', event, time: new Date().toISOString(), ...fields }));
  },
};
// Pass metadata only: never pass tokens, credentials, request bodies or audio/text submissions.
