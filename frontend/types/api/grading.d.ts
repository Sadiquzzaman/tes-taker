type GradingStatus = "NEEDS_GRADING" | "GRADED" | "PUBLISHED";

type SubmissionGradingStatus = "PENDING" | "GRADED";

interface GradingListQuery {
  status?: GradingStatus;
  page?: number;
  limit?: number;
  search?: string;
}

interface GradingSummaryQuery {
  page?: number;
  limit?: number;
  search?: string;
}

interface FetchGradingSummaryRequest {
  examId: string;
  currentPage: number;
  search: string;
}

interface GradingSummaryPayload {
  exam: GradingExamSummary;
  stats: GradingExamStats;
  submissions: GradingSubmissionListItem[];
}

interface GradingPaginationMeta {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
}

interface GradingListResponse extends ApiResponse<GradingListItem[]> {
  meta: GradingPaginationMeta;
}

interface GradingListItem {
  id: string;
  test_name: string | null;
  subject: string | null;
  class_name: string | null;
  exam_end_time: string;
  lifecycle_status: "pending" | "ongoing" | "completed";
  total_participants: number;
  submitted_count: number;
  graded_count: number;
  pending_count: number;
  average_percentage: number | null;
  has_manual_questions: boolean;
  is_result_published: boolean;
  result_published_at: string | null;
  grading_status: GradingStatus;
  /** Read-only for a class teacher: another teacher's test, their section's students only. */
  view_only?: boolean;
}

interface GradingExamSummary {
  id: string;
  test_name: string | null;
  subject: string | null;
  class_name: string | null;
  total_marks: number;
  has_manual_questions: boolean;
  grading_status: GradingStatus;
  is_result_published: boolean;
  result_published_at: string | null;
  passing_score: number | null;
  exam_end_time: string;
  /** Read-only for a class teacher: another teacher's test, their section's students only. */
  view_only?: boolean;
}

interface GradingExamStats {
  total_students: number;
  submissions: number;
  not_submitted: number;
  graded: number;
  pending: number;
  average_percentage: number | null;
}

interface GradingSubmissionListItem {
  submission_id: string;
  student_id: string;
  student_name: string | null;
  email: string | null;
  phone: string | null;
  submitted_at: string | null;
  started_at?: string | null;
  status: string;
  total_score: number | null;
  max_score: number | null;
  percentage: number | null;
  grade?: Grade | null;
  is_graded: boolean;
  grading_status: SubmissionGradingStatus;
  browser_switch_count?: number;
  tab_switch_count?: number;
  disqualification_reason?: string | null;
  proctoring_summary?: {
    total_violations: number;
    total_red_flag_points: number;
    counts_by_type: Record<string, number>;
  };
  proctoring_events?: Array<{
    id: string;
    type: string;
    message: string;
    points?: number;
    timestamp: string;
  }>;
}

interface GradingSummaryResponse extends ApiResponse<GradingSummaryPayload> {
  meta: GradingPaginationMeta;
}

interface SubmissionOption {
  id: string;
  text: string;
  image_url: string | null;
}

interface SubmissionMatchingOption {
  id: string;
  text: string;
  image: string | null;
}

interface SubmissionAnswerOptionId {
  type: "optionId";
  correct_answer: string[];
  student_selected: string[];
}

interface SubmissionAnswerMatchingOrdering {
  type: "matchingOrdering";
  correct_answer: string[];
  student_selected: string[];
}

interface SubmissionAnswerText {
  type: "text";
  student_answer: string;
  explanation?: string | null;
}

type SubmissionAnswer = SubmissionAnswerOptionId | SubmissionAnswerMatchingOrdering | SubmissionAnswerText;

interface SubmissionQuestion {
  question_id: string;
  question: string;
  instruction: string;
  image_url: string | null;
  points: number;
  type: string;
  sub_type: string;
  options?: SubmissionOption[];
  matchingOptions?: {
    left: SubmissionMatchingOption[];
    right: SubmissionMatchingOption[];
  };
  answer: SubmissionAnswer;
  is_correct: boolean | null;
  marks_obtained: number;
}

interface SubmissionPassageQuestion {
  id: string;
  type: "passage-question";
  passageText: string;
  childQuestions: SubmissionQuestion[];
}

type SubmissionQuestionItem = SubmissionQuestion | SubmissionPassageQuestion;

interface SubmissionGradingDetail {
  submission: {
    submission_id: string;
    exam_id: string;
    student_id: string;
    student_name: string | null;
    email: string | null;
    phone: string | null;
    submitted_at: string | null;
    status: string;
    total_score: number;
    max_score: number;
    percentage: number;
    grade?: Grade | null;
    is_graded: boolean;
    grading_status: SubmissionGradingStatus;
  };
  questions: SubmissionQuestionItem[];
  totals: {
    manual_total_count: number;
    manual_graded_count: number;
    auto_total_count: number;
    auto_graded_count: number;
  };
}

interface QuestionGradeInput {
  question_id: string;
  marks_obtained: number;
  explanation: string;
}

interface SaveSubmissionGradesPayload {
  grades: QuestionGradeInput[];
}

interface SaveSubmissionGradesRequest {
  examId: string;
  submissionId: string;
  payload: SaveSubmissionGradesPayload;
}

interface PublishGradeResultsRequest {
  examId: string;
}

interface SaveSubmissionGradesResponse {
  submission_id: string;
  total_score: number;
  max_score: number;
  percentage: number;
  is_graded: boolean;
  grading_status: SubmissionGradingStatus;
  manual_graded_count: number;
  manual_total_count: number;
}

interface PublishResultResponse {
  is_result_published: boolean;
  result_published_at: string;
  grading_status: "PUBLISHED";
}
