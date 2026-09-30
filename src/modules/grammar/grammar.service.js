import { notImplemented } from '../../shared/errors/app-error.js';

// Điểm ngữ pháp theo ngôn ngữ/độ khó, ví dụ, bài tập và luyện lại câu sai.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê điểm ngữ pháp theo ngôn ngữ và độ khó.
export async function listGrammarPoints({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('grammar.listGrammarPoints');
}

// Lấy chi tiết điểm ngữ pháp và ví dụ.
export async function getGrammarPoint({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('grammar.getGrammarPoint');
}

// Liệt kê bài tập theo điểm ngữ pháp.
export async function listGrammarExercises({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('grammar.listGrammarExercises');
}

// Lấy câu ngữ pháp người dùng cần luyện lại.
export async function listIncorrectGrammarExercises({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('grammar.listIncorrectGrammarExercises');
}
