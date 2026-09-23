import * as service from './notifications.service.js';
import { sendData } from '../../shared/http/respond.js';

// Template only: not mounted by the router. Rename when implementing a real operation.
export async function handleRequest(req, res) {
  const result = await service.execute({ user: req.user, input: req.validated });
  return sendData(res, result);
}
