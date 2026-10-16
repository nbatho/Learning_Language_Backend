// Success envelope. The status defaults to the contract's `status` (set by build-router), else 200.
export function sendData(res, data, status = res.locals.successStatus ?? 200) {
  return res.status(status).json({ data, requestId: res.locals.requestId });
}
