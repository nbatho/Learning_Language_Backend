export function sendData(res, data, status = res.locals.successStatus ?? 200) {
  if (res.locals.responseHandler) return res.locals.responseHandler(res, data, status);
  return res.status(status).json({ data, requestId: res.locals.requestId });
}
