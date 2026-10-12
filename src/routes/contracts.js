// Shared request/response contracts. Auth and users are implemented; other modules remain scaffolds.
// Keep request schemas here so HTTP validation and OpenAPI stay aligned.
const str = (maxLength = 255) => ({ type: 'string', minLength: 1, maxLength });
const uuid = { type: 'string', format: 'uuid' };
const dateTime = { type: 'string', format: 'date-time' };
const date = { type: 'string', format: 'date' };
const bool = { type: 'boolean' };
const integer = (minimum = 0, maximum = 2147483647) => ({ type: 'integer', minimum, maximum });
const number = (minimum = 0, maximum = 100) => ({ type: 'number', minimum, maximum });
const values = (...enumValues) => ({ type: 'string', enum: enumValues });
const array = (items, maxItems = 100) => ({ type: 'array', items, maxItems });
const optional = (schema) => ({ ...schema, optional: true });
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const object = (properties = {}) => {
  const clean = Object.fromEntries(Object.entries(properties).map(([key, value]) => {
    const { optional: ignored, ...schema } = value;
    return [key, schema];
  }));
  return {
    type: 'object',
    additionalProperties: false,
    properties: clean,
    required: Object.entries(properties).filter(([, value]) => !value.optional).map(([key]) => key),
  };
};
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const page = (item) => object({ items: array(item), nextCursor: nullable(str(500)) });
const receipt = object({ id: uuid, status: str(40) });
const confirmation = object({ success: bool });
const language = values('en', 'zh');
const pageFields = { limit: optional(integer(1, 100)), cursor: optional(str(500)) };
const pagination = object(pageFields);
const requestId = str(128);
const featureFlags = object({
  vocabulary: optional(bool), srs: optional(bool), grammar: optional(bool),
  listening: optional(bool), reading: optional(bool), writing: optional(bool),
  speaking: optional(bool), pronunciation: optional(bool), ocr: optional(bool),
  assessment: optional(bool), games: optional(bool), planner: optional(bool),
});
const answerValue = { oneOf: [str(200), array(str(100), 100)] };
const scheduleWindow = object({ weekday: integer(1, 7), start: str(5), end: str(5) });
const assessmentResponse = object({ itemId: uuid, value: { oneOf: [str(50000), array(str(100), 100)] } });
const radicalFields = {
  guideId: uuid, languageCode: values('zh'), radicalNumber: integer(1, 214), character: str(10), symbol: str(10),
  strokeCount: integer(1, 30), variants: array(str(10), 20),
};
const drawingPoint = { type: 'array', items: number(-1024, 2048), minItems: 2, maxItems: 2 };

export const dataSchemas = {
  UserProfile: object({ id: uuid, displayName: str(100), email: nullable(str(320)), preferredLanguage: nullable(language),
    timezone: str(100), uiLocale: str(10), explanationLocale: str(10), roles: array(str(40)), createdAt: dateTime, updatedAt: dateTime }),
  AuthSession: object({ accessToken: str(4096), refreshToken: str(64), expiresAt: dateTime, user: ref('UserProfile') }),
  Language: object({ code: language, name: str(80), capabilities: featureFlags }),
  Course: object({ id: uuid, languageCode: language, title: str(200), level: str(40), status: str(40), featureFlags }),
  Unit: object({ id: uuid, courseId: uuid, title: str(200), order: integer() }),
  Lesson: object({ id: uuid, courseId: uuid, unitId: uuid, title: str(200), contentVersion: integer(1), status: str(40), content: optional(object({ stimuli: optional(array(object({ type: str(40), text: optional(str(50000)), mediaUrl: optional(str(2048)) })) ) })) }),
  RadicalSummary: object(radicalFields),
  RadicalGuide: object({ ...radicalFields, guidance: array(str(1000), 10),
    coordinateSystem: object({ viewBox: str(100), transform: str(100) }),
    strokes: array(object({ order: integer(1, 30), nextOrder: nullable(integer(1, 30)), instruction: str(1000),
      startPoint: drawingPoint, endPoint: drawingPoint, path: str(5000),
      median: { ...array(drawingPoint, 500), minItems: 2 } }), 30),
  }),
  Exercise: object({ id: uuid, lessonId: uuid, type: values('ordering', 'multiple_choice', 'other'), skill: str(40), prompt: str(5000), options: optional(array(object({ id: str(100), text: str(1000), pinyin: optional(str(200)) }))), guidance: optional(str(5000)) }),
  Lexeme: object({ id: uuid, languageCode: language, text: str(500), pronunciation: nullable(str(500)),
    pronunciationType: nullable(values('pinyin', 'ipa')), traditional: array(str(100), 20),
    meanings: array(object({ senseIndex: integer(1), locale: values('vi', 'en', 'zh'), partOfSpeech: nullable(str(40)),
      gloss: str(1000), examples: optional(array(str(2000))) })), audioUrl: nullable(str(2048)) }),
  Topic: object({ id: uuid, languageCode: language, title: str(200) }),
  ReviewCard: object({ id: uuid, lexemeId: uuid, dueAt: dateTime, version: integer(), ease: number(1, 5) }),
  GrammarPoint: object({ id: uuid, languageCode: language, title: str(200), level: str(40), explanation: str(10000), examples: array(str(2000)) }),
  PracticePrompt: object({ id: uuid, lessonId: uuid, skill: values('writing', 'speaking'), prompt: str(10000), guidance: optional(str(10000)) }),
  PracticeSession: object({ id: uuid, lessonId: uuid, contentVersion: integer(1), status: values('in_progress', 'completed', 'abandoned'), exerciseIds: array(uuid), answeredExerciseIds: array(uuid), correctCount: integer(), totalCount: integer() }),
  AnswerResult: object({ answerId: uuid, sessionId: uuid, exerciseId: uuid, correct: bool, completedSentence: nullable(str(5000)), explanation: nullable(str(5000)), answeredCount: integer(), totalCount: integer(), sessionStatus: str(40) }),
  PronunciationTask: object({ id: uuid, lessonId: uuid, text: str(5000), audioUrl: nullable(str(2048)) }),
  PronunciationAttempt: object({ id: uuid, taskId: uuid, status: values('pending', 'processing', 'completed', 'failed'), feedback: nullable(str(10000)), score: nullable(number()) }),
  Assessment: object({ id: uuid, courseId: uuid, title: str(200), type: str(40), durationMinutes: integer(1), sectionCount: integer(1), status: str(40) }),
  Assignment: object({ id: uuid, assessmentId: uuid, opensAt: dateTime, dueAt: dateTime, status: str(40) }),
  AssessmentAttempt: object({ id: uuid, assignmentId: uuid, status: str(40), expiresAt: dateTime, version: integer(), responses: optional(array(assessmentResponse)) }),
  AssessmentResult: object({ attemptId: uuid, status: str(40), totalScore: nullable(number()), passed: nullable(bool), sections: array(object({ skill: str(40), score: nullable(number()) })) }),
  GameSession: object({ id: uuid, mode: values('matching', 'quiz'), status: str(40), expiresAt: dateTime, score: integer(0, 100), questions: array(object({ id: str(100), prompt: str(2000), options: array(object({ id: str(100), text: str(1000) })) })) }),
  StudyPlan: object({ id: uuid, courseId: uuid, status: str(40), timezone: str(100), weeklyMinutes: integer(), availability: array(scheduleWindow), version: integer() }),
  PlanTask: object({ id: uuid, planId: uuid, title: str(200), startsAt: dateTime, endsAt: dateTime, status: str(40), scheduleVersion: integer() }),
  NotificationPreferences: object({ enabled: bool, timezone: str(100), quietStart: str(5), quietEnd: str(5) }),
  NotificationEvent: object({ id: uuid, type: str(80), scheduledAt: dateTime, status: str(40) }),
  LessonProgress: object({ lessonId: uuid, completedAt: nullable(dateTime), attemptCount: integer(), bestScore: nullable(number()), status: str(40) }),
  CourseProgress: object({ courseId: uuid, completedLessons: integer(), totalLessons: integer(), percent: number() }),
  Stats: object({ from: date, to: date, timezone: str(100), activeSeconds: integer(), completedLessons: integer(), reviewedLexemes: integer(), accuracy: nullable(number()) }),
  StudySession: object({ id: uuid, courseId: uuid, status: str(40), startedAt: dateTime, activeSeconds: integer() }),
};

function operation(method, path, handler, summary, options = {}) {
  return { method, path, handler, summary, ...options };
}
const get = (path, handler, summary, options) => operation('get', path, handler, summary, options);
const post = (path, handler, summary, options) => operation('post', path, handler, summary, options);
const patch = (path, handler, summary, options) => operation('patch', path, handler, summary, options);
const put = (path, handler, summary, options) => operation('put', path, handler, summary, options);
const del = (path, handler, summary, options) => operation('delete', path, handler, summary, options);

export const contracts = {
  auth: [
    post('/register', 'register', 'Đăng ký tài khoản và gửi OTP email', { public: true, status: 201, body: object({ email: { type: 'string', format: 'email', maxLength: 320 }, password: { ...str(72), minLength: 8, description: 'Tối đa 72 byte UTF-8.' }, displayName: str(100) }), data: receipt }),
    post('/otp/request', 'requestOtp', 'Gửi lại mã OTP email', { public: true, body: object({ email: { type: 'string', format: 'email', maxLength: 320 } }), data: confirmation }),
    post('/otp/verify', 'verifyOtp', 'Xác minh mã OTP', { public: true, body: object({ email: { type: 'string', format: 'email', maxLength: 320 }, code: { type: 'string', pattern: '^[0-9]{6}$' } }), data: confirmation }),
    post('/login', 'login', 'Đăng nhập và cấp phiên JWT', { public: true, body: object({ email: { type: 'string', format: 'email', maxLength: 320 }, password: str(128) }), data: ref('AuthSession') }),
    post('/google', 'googleLogin', 'Đăng nhập bằng Google ID token đã xác minh', { public: true, body: object({ idToken: str(10000) }), data: ref('AuthSession') }),
    post('/google/link', 'linkGoogle', 'Liên kết Google với tài khoản đang đăng nhập', { body: object({ idToken: str(10000) }), data: confirmation }),
    get('/google/authorize', 'googleAuthorize', 'Chuyển tới Google OAuth 2.0 với PKCE', { public: true, redirect: true, data: confirmation }),
    get('/google/callback', 'googleCallback', 'Nhận authorization code và cấp phiên JWT', { public: true, query: object({
      state: str(128), code: optional(str(4096)), error: optional(str(200)), error_description: optional(str(1000)),
      scope: optional(str(2000)), authuser: optional(str(10)), prompt: optional(str(100)), hd: optional(str(255)),
    }), data: ref('AuthSession') }),
    post('/token/refresh', 'refreshToken', 'Làm mới access token', { public: true, body: object({ refreshToken: str(4096) }), data: object({ accessToken: str(4096), refreshToken: str(4096), expiresAt: dateTime }) }),
    post('/logout', 'logout', 'Đăng xuất', { data: confirmation }),
    post('/password/reset-request', 'requestPasswordReset', 'Yêu cầu đặt lại mật khẩu', { public: true, body: object({ email: { type: 'string', format: 'email' } }), data: confirmation }),
    post('/password/reset', 'resetPassword', 'Đặt lại mật khẩu và thu hồi các phiên', { public: true, body: object({ token: str(4096), newPassword: { ...str(72), minLength: 8, description: 'Tối đa 72 byte UTF-8.' } }), data: confirmation }),
  ],
  users: [
    get('/me', 'getProfile', 'Hồ sơ người dùng', { data: ref('UserProfile') }),
    patch('/me', 'updateProfile', 'Cập nhật hồ sơ', { body: object({ displayName: optional(str(100)), preferredLanguage: optional(language), timezone: optional(str(100)),
      uiLocale: optional(values('vi', 'en', 'zh')), explanationLocale: optional(values('vi', 'en', 'zh')) }), data: ref('UserProfile') }),
    patch('/me/preferences', 'updatePreferences', 'Cập nhật tùy chọn học', { body: object({ preferredLanguage: optional(language), timezone: optional(str(100)),
      uiLocale: optional(values('vi', 'en', 'zh')), explanationLocale: optional(values('vi', 'en', 'zh')) }), data: ref('UserProfile') }),
    get('/roles', 'listRoles', 'Danh sách vai trò', { roles: ['content_admin'], query: object({ userId: uuid }), data: array(str(40)) }),
    post('/roles', 'assignRole', 'Gán vai trò', { roles: ['content_admin'], body: object({ userId: uuid, role: values('learner', 'content_admin', 'reviewer') }), data: confirmation }),
    del('/roles/:role', 'revokeRole', 'Thu hồi vai trò', { roles: ['content_admin'], query: object({ userId: uuid }), data: confirmation }),
  ],
  courses: [
    get('/languages', 'listLanguages', 'Danh sách ngôn ngữ', { data: array(ref('Language')) }),
    get('/me/enrollments', 'listEnrollments', 'Khóa học đã ghi danh', { data: array(ref('Course')) }),
    get('/', 'listCourses', 'Danh sách khóa học', { query: object({ languageCode: optional(language), ...pageFields }), data: page(ref('Course')) }),
    get('/:courseId', 'getCourse', 'Chi tiết khóa học', { data: ref('Course') }),
    get('/:courseId/units', 'listUnits', 'Mô-đun trong khóa học', { data: array(ref('Unit')) }),
    post('/:courseId/enrollments', 'enrollCourse', 'Ghi danh khóa học', { data: object({ courseId: uuid, enrolledAt: dateTime, status: str(40) }) }),
  ],
  features: [
    get('/courses/:courseId', 'getAvailableFeatures', 'Chức năng khả dụng của khóa', { data: featureFlags }),
    patch('/languages/:languageCode', 'updateLanguageFeatures', 'Cập nhật chức năng của ngôn ngữ', { roles: ['content_admin'], body: featureFlags, data: featureFlags }),
    patch('/courses/:courseId', 'updateCourseFeatures', 'Cập nhật chức năng của khóa', { roles: ['content_admin'], body: featureFlags, data: featureFlags }),
  ],
  lessons: [
    get('/', 'listLessons', 'Danh sách bài học', { query: object({ courseId: uuid, unitId: optional(uuid), ...pageFields }), data: page(ref('Lesson')) }),
    get('/:lessonId', 'getLesson', 'Nội dung bài học', { data: ref('Lesson') }),
    get('/:lessonId/progress', 'getLessonProgress', 'Tiến độ bài học', { data: ref('LessonProgress') }),
    post('/:lessonId/publish', 'publishLesson', 'Phát hành bài học', { roles: ['content_admin'], body: object({ expectedVersion: integer(1) }), data: ref('Lesson') }),
  ],
  exercises: [
    get('/lessons/:lessonId', 'listLessonExercises', 'Bài tập trong bài học', { data: array(ref('Exercise')) }),
    get('/attempts/:attemptId', 'getAttempt', 'Kết quả lượt làm bài', { data: object({ id: uuid, lessonId: uuid, correctItems: integer(), totalItems: integer(), score: number(), submittedAt: dateTime }) }),
    get('/:exerciseId', 'getExercise', 'Chi tiết bài tập', { data: ref('Exercise') }),
    post('/:exerciseId/attempts', 'submitAnswer', 'Nộp đáp án từng câu', { body: object({ sessionId: uuid, contentVersion: integer(1), value: answerValue, clientRequestId: requestId, retryOfAnswerId: optional(uuid) }), data: ref('AnswerResult') }),
    post('/lessons/:lessonId/attempts', 'submitLessonAttempt', 'Nộp toàn bài', { body: object({ contentVersion: integer(1), clientRequestId: requestId, answers: array(object({ exerciseId: uuid, value: answerValue }), 100) }), data: object({ attemptId: uuid, correctItems: integer(), totalItems: integer(), score: number(), completedAt: dateTime }) }),
  ],
  vocabulary: [
    get('/search', 'searchLexemes', 'Tra từ', { query: object({ languageCode: language, q: str(200), ...pageFields }), data: page(ref('Lexeme')) }),
    get('/topics', 'listTopics', 'Danh sách chủ đề', { query: object({ languageCode: language }), data: array(ref('Topic')) }),
    get('/topics/:topicId/lexemes', 'listTopicLexemes', 'Từ trong chủ đề', { query: pagination, data: page(ref('Lexeme')) }),
    get('/lessons/:lessonId/lexemes', 'listLessonLexemes', 'Từ trong bài học', { data: array(ref('Lexeme')) }),
    get('/:lexemeId', 'getLexeme', 'Chi tiết từ', { data: ref('Lexeme') }),
  ],
  reviews: [
    get('/due', 'listDueCards', 'Thẻ đến hạn', { query: object({ languageCode: language, courseId: optional(uuid), limit: optional(integer(1, 100)) }), data: array(ref('ReviewCard')) }),
    get('/schedule', 'getReviewSchedule', 'Lịch ôn tập', { query: object({ languageCode: language, courseId: optional(uuid) }), data: object({ dueCount: integer(), nextDueAt: nullable(dateTime), cards: array(ref('ReviewCard')) }) }),
    post('/', 'submitReview', 'Gửi kết quả ôn thẻ', { body: object({ cardId: uuid, rating: integer(0, 5), expectedVersion: integer(), clientRequestId: requestId, courseId: optional(uuid) }), data: ref('ReviewCard') }),
    post('/topics/:topicId/cards', 'addCardsFromTopic', 'Thêm thẻ từ chủ đề', { body: object({ courseId: optional(uuid) }), data: object({ addedCount: integer(), existingCount: integer() }) }),
  ],
  grammar: [
    get('/incorrect-exercises', 'listIncorrectGrammarExercises', 'Câu ngữ pháp cần luyện lại', { query: object({ languageCode: language, ...pageFields }), data: page(ref('Exercise')) }),
    get('/', 'listGrammarPoints', 'Danh sách điểm ngữ pháp', { query: object({ languageCode: language, level: optional(str(40)), ...pageFields }), data: page(ref('GrammarPoint')) }),
    get('/:grammarPointId/exercises', 'listGrammarExercises', 'Bài tập theo điểm ngữ pháp', { data: array(ref('Exercise')) }),
    get('/:grammarPointId', 'getGrammarPoint', 'Chi tiết điểm ngữ pháp', { data: ref('GrammarPoint') }),
  ],
  handwriting: [
    get('/guides', 'listStrokeGuides', 'Danh sách 214 bộ thủ tiếng Trung', { query: object({ languageCode: values('zh'), ...pageFields }), data: page(ref('RadicalSummary')) }),
    get('/guides/:character', 'getStrokeGuide', 'Hướng dẫn bộ thủ và chữ liên quan', { query: object({ languageCode: optional(values('zh')) }), data: ref('RadicalGuide') }),
  ],
  practice: [
    get('/writing-prompts', 'listWritingPrompts', 'Đề tự luyện Writing', { query: object({ courseId: uuid, ...pageFields }), data: page(ref('PracticePrompt')) }),
    get('/speaking-prompts', 'listSpeakingPrompts', 'Đề tự luyện Speaking', { query: object({ courseId: uuid, ...pageFields }), data: page(ref('PracticePrompt')) }),
    post('/sessions', 'startPracticeSession', 'Mở hoặc khôi phục phiên luyện', { body: object({ lessonId: uuid, contentVersion: integer(1), clientRequestId: requestId }), data: ref('PracticeSession') }),
    get('/sessions/:sessionId', 'getPracticeSession', 'Chi tiết phiên luyện', { data: ref('PracticeSession') }),
    post('/sessions/:sessionId/abandon', 'abandonPracticeSession', 'Hủy phiên luyện', { data: ref('PracticeSession') }),
    post('/self-practice', 'recordSelfPractice', 'Ghi nhận tự luyện', { body: object({ promptId: uuid, skill: values('writing', 'speaking'), practicedAt: dateTime, durationSeconds: integer(0, 86400), clientRequestId: requestId }), data: receipt }),
  ],
  pronunciation: [
    get('/tasks', 'listTasks', 'Câu luyện phát âm', { query: object({ lessonId: uuid, ...pageFields }), data: page(ref('PronunciationTask')) }),
    get('/tasks/:taskId', 'getTask', 'Chi tiết câu phát âm', { data: ref('PronunciationTask') }),
    get('/attempts', 'listAttempts', 'Lịch sử phát âm', { query: object({ taskId: optional(uuid), ...pageFields }), data: page(ref('PronunciationAttempt')) }),
    post('/attempts', 'createAttempt', 'Tạo lượt phát âm', { body: object({ taskId: uuid, mediaId: uuid, clientRequestId: requestId }), data: ref('PronunciationAttempt') }),
    get('/attempts/:attemptId', 'getAttempt', 'Trạng thái lượt phát âm', { data: ref('PronunciationAttempt') }),
  ],
  assessments: [
    get('/assignments/me', 'listAssignments', 'Bài kiểm tra được giao', { data: array(ref('Assignment')) }),
    get('/', 'listAssessments', 'Danh sách đề kiểm tra', { query: object({ courseId: uuid, ...pageFields }), data: page(ref('Assessment')) }),
    get('/:assessmentId', 'getAssessment', 'Chi tiết đề kiểm tra', { data: ref('Assessment') }),
    post('/assignments/:assignmentId/attempts', 'startAttempt', 'Bắt đầu bài kiểm tra', { body: object({ clientRequestId: requestId }), data: ref('AssessmentAttempt') }),
    put('/attempts/:attemptId/responses/:itemId', 'saveResponse', 'Tự lưu đáp án', { body: object({ value: assessmentResponse.properties.value, expectedVersion: integer(), clientRequestId: requestId }), data: object({ attemptId: uuid, itemId: uuid, version: integer(), savedAt: dateTime }) }),
    post('/attempts/:attemptId/submit', 'submitAttempt', 'Nộp bài kiểm tra', { body: object({ clientRequestId: requestId }), data: ref('AssessmentAttempt') }),
    get('/attempts/:attemptId/result', 'getResult', 'Kết quả bài kiểm tra', { data: ref('AssessmentResult') }),
    post('/attempts/:attemptId/reviewer', 'assignReviewer', 'Phân công người chấm', { roles: ['content_admin'], body: object({ reviewerId: uuid, sectionId: uuid }), data: confirmation }),
    post('/attempts/:attemptId/rubric', 'submitRubricScore', 'Chấm rubric', { roles: ['reviewer'], body: object({ sectionId: uuid, criteria: array(object({ criterionId: uuid, score: integer(0, 5) }), 4), expectedVersion: integer(), changeReason: optional(str(2000)) }), data: ref('AssessmentResult') }),
    post('/attempts/:attemptId/review-requests', 'requestReview', 'Yêu cầu xem lại điểm', { body: object({ reason: str(2000) }), data: receipt }),
  ],
  games: [
    post('/sessions', 'startSession', 'Bắt đầu trò chơi', { body: object({ courseId: uuid, mode: values('matching', 'quiz'), clientRequestId: requestId }), data: ref('GameSession') }),
    get('/sessions/:sessionId', 'getSession', 'Trạng thái trò chơi', { data: ref('GameSession') }),
    post('/sessions/:sessionId/answers', 'submitAnswer', 'Trả lời câu trò chơi', { body: object({ questionId: str(100), selectedId: str(100), clientRequestId: requestId }), data: object({ questionId: str(100), correct: bool, score: integer(0, 100), remainingQuestions: integer() }) }),
    post('/sessions/:sessionId/finish', 'finishSession', 'Kết thúc trò chơi', { data: ref('GameSession') }),
  ],
  planner: [
    get('/tasks', 'listTasks', 'Lịch nhiệm vụ', { query: object({ courseId: uuid, from: date, to: date }), data: array(ref('PlanTask')) }),
    get('/plans/:courseId', 'getPlan', 'Kế hoạch học', { data: ref('StudyPlan') }),
    put('/plans/:courseId/goals', 'saveGoals', 'Lưu mục tiêu', { body: object({ weeklyMinutes: integer(1, 10080), targetDate: optional(date), expectedVersion: optional(integer()) }), data: ref('StudyPlan') }),
    put('/plans/:courseId/availability', 'updateAvailability', 'Cập nhật khung rảnh', { body: object({ timezone: str(100), windows: array(scheduleWindow, 50), expectedVersion: integer() }), data: ref('StudyPlan') }),
    post('/plans/:courseId/tasks/generate', 'generateTasks', 'Lập lịch nhiệm vụ', { body: object({ from: date, to: date, expectedVersion: integer() }), data: array(ref('PlanTask')) }),
    post('/tasks/:taskId/reschedule', 'rescheduleTask', 'Dời nhiệm vụ', { body: object({ startsAt: dateTime, endsAt: dateTime, expectedVersion: integer() }), data: ref('PlanTask') }),
    post('/plans/:courseId/pause', 'pausePlan', 'Tạm dừng kế hoạch', { data: ref('StudyPlan') }),
    post('/plans/:courseId/resume', 'resumePlan', 'Tiếp tục kế hoạch', { data: ref('StudyPlan') }),
  ],
  notifications: [
    get('/preferences', 'getPreferences', 'Tùy chọn thông báo', { data: ref('NotificationPreferences') }),
    put('/preferences', 'updatePreferences', 'Cập nhật thông báo', { body: object({ enabled: bool, timezone: str(100), quietStart: str(5), quietEnd: str(5) }), data: ref('NotificationPreferences') }),
    post('/devices', 'registerDeviceToken', 'Đăng ký thiết bị', { body: object({ installationId: uuid, platform: values('android', 'ios'), pushToken: str(4096) }), data: receipt }),
    del('/devices/:deviceId', 'revokeDeviceToken', 'Thu hồi thiết bị', { data: confirmation }),
    get('/events', 'listEvents', 'Lịch sử nhắc học', { query: pagination, data: page(ref('NotificationEvent')) }),
  ],
  progress: [
    get('/courses/:courseId', 'getCourseProgress', 'Tiến độ khóa học', { data: ref('CourseProgress') }),
    get('/lessons/:lessonId', 'getLessonProgress', 'Tiến độ bài học', { data: ref('LessonProgress') }),
    get('/stats/weekly', 'getWeeklyStats', 'Thống kê tuần', { query: object({ courseId: optional(uuid), from: date, timezone: str(100) }), data: ref('Stats') }),
    get('/stats/monthly', 'getMonthlyStats', 'Thống kê tháng', { query: object({ courseId: optional(uuid), from: date, timezone: str(100) }), data: ref('Stats') }),
    post('/study-sessions', 'startStudySession', 'Bắt đầu phiên học', { body: object({ courseId: uuid, resourceKind: optional(values('lesson', 'review', 'pronunciation', 'game', 'assessment', 'self_practice')), clientRequestId: requestId }), data: ref('StudySession') }),
    post('/study-sessions/:sessionId/heartbeat', 'heartbeatStudySession', 'Gửi heartbeat phiên học', { body: object({ activeSeconds: integer(0, 120) }), data: ref('StudySession') }),
    post('/study-sessions/:sessionId/end', 'endStudySession', 'Kết thúc phiên học', { data: ref('StudySession') }),
  ],
};

export function requestSchema(contract) {
  const params = Object.fromEntries([...contract.path.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)].map(([, name]) => [name,
    name === 'languageCode' ? language
      : name === 'role' ? values('learner', 'content_admin', 'reviewer')
        : name === 'character' ? str(10) : uuid,
  ]));
  return {
    params: object(params),
    query: contract.query ?? object(),
    body: contract.body,
  };
}
