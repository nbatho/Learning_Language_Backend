import { notImplemented } from '../../shared/errors/app-error.js';

// Điểm ngữ pháp theo ngôn ngữ/độ khó, ví dụ, bài tập và luyện lại câu sai.
// Liệt kê điểm ngữ pháp theo ngôn ngữ và độ khó.
export async function listGrammarPoints({ user, input } = {}) {
  notImplemented('grammar.listGrammarPoints');
}

// Lấy chi tiết điểm ngữ pháp và ví dụ.
export async function getGrammarPoint({ user, input } = {}) {
  notImplemented('grammar.getGrammarPoint');
}

// Liệt kê bài tập theo điểm ngữ pháp.
export async function listGrammarExercises({ user, input } = {}) {
  notImplemented('grammar.listGrammarExercises');
}

// Lấy câu ngữ pháp người dùng cần luyện lại.
export async function listIncorrectGrammarExercises({ user, input } = {}) {
  notImplemented('grammar.listIncorrectGrammarExercises');
}
