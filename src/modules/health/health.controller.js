import { sendData } from '../../shared/http/respond.js';

export function createHealthController(service) {
  return {
    live(req, res) {
      return sendData(res, service.live());
    },
    async ready(req, res) {
      return sendData(res, await service.ready());
    },
  };
}
