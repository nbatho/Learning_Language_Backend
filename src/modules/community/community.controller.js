import * as service from './community.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listGroups(req, res) {
  const result = await service.listGroups({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function joinGroup(req, res) {
  const result = await service.joinGroup({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function leaveGroup(req, res) {
  const result = await service.leaveGroup({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listPosts(req, res) {
  const result = await service.listPosts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function createPost(req, res) {
  const result = await service.createPost({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function addComment(req, res) {
  const result = await service.addComment({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function reportContent(req, res) {
  const result = await service.reportContent({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function moderateReport(req, res) {
  const result = await service.moderateReport({ user: req.user, input: req.validated });
  return sendData(res, result);
}
