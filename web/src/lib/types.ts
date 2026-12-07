export interface Period {
  period: number;
  start: string;
  end: string;
}

export interface Settings {
  /** 관리형 시간표: bell times of the periods and the periods ticked per weekday (0 = Sunday). */
  kioskFaceSleep?: boolean;
  kioskGaze?: boolean;
  kioskGazeCalibAt?: string;
  managed?: { on: boolean; times: [string, string][]; days: Record<string, number[]> };
  schoolName?: string;
  schoolLevel: 'els' | 'mis' | 'his';
  schoolOfficeCode?: string;
  schoolCode?: string;
  schoolGrade?: string;
  schoolClass?: string;
  defaultSchoolYear: number;
  defaultSemester: number;
  dayStart: string;
  dayEnd: string;
  timetableColorBy: 'grade' | 'subject';
  projectCategories: string[];
  periods: Period[];
  timetableCycleStart?: string;
  dailyKakao: boolean;
  dailyKakaoTime: string;
  morningKakaoTime: string;
  deadlineKakaoTime: string;
  weeklyKakao: boolean;
  kakaoLast?: { at: string; ok: boolean; error: string };
  dailyStudyGoal: number;
  dayResetHour: number;
  travelBufferMinutes?: number;
  autoDinner?: boolean;
  autoPlaceNextDay?: boolean;
  materialTasks?: boolean;
  materialLocations?: string[];
  homeTripAt?: string;
  homeTripMinutes?: number;
  subjects: string[];
  subjectAliases: Record<string, string>;
  lunchStart: string;
  lunchEnd: string;
}

export type IntegrationKey = 'google' | 'gmail' | 'icloud_mail' | 'kakao' | 'neis' | 'apple_calendar' | 'apple_caldav' | 'apple_ics_import' | 'greenlamp';

export interface Me {
  id: string;
  name: string;
  avatarData?: string | null;
  rpId?: string;
  phone: string;
  noticeConsent: boolean;
  createdAt: string;
  passkeyCount: number;
  settings: Settings;
  integrations: Record<IntegrationKey, { connected: boolean; updatedAt?: string }>;
  csrfToken?: string;
}

export type Priority = 'low' | 'normal' | 'high';

export interface Task {
  id: string;
  /** Takes the whole day: shown on the day, never placed into free time. */
  all_day?: boolean;
  fixed?: boolean;
  title: string;
  description: string;
  due_date: string;
  deadline: string | null;
  start_time: string | null;
  duration_minutes: number;
  category: string;
  completed: boolean;
  priority: Priority;
  project_id: string | null;
  assessment_id: string | null;
  plan_id: string | null;
  kind: string;
  recurrence: Recurrence | null;
  subtasks: { title: string; done: boolean }[];
  material_id?: string | null;
  /** A 단어장's daily round (a 반복 숙제 tied to a word book). */
  vocab_book_id?: string | null;
  /** Homework to finish before this one. */
  after_ids?: string[];
  /** Multiple 자료함 books linked to this task. */
  material_ids?: string[];
  material_page_from?: number | null;
  material_page_to?: number | null;
  /** Free-form chapter/problem scope, separate from numeric page range. */
  material_range?: string;
}

export type Recurrence = 'daily' | 'weekdays' | 'weekly' | 'monthly';

export interface Lesson {
  id: string;
  weekday: number;
  period: number;
  week_pattern?: 'every' | 'A' | 'B';
  subject: string;
  start_time: string | null;
  end_time: string | null;
  room: string;
  grade_level: number | null;
  class_name: string;
  color: string;
}

export interface RecurringEvent {
  id: string;
  title: string;
  category: string;
  weekday: number;
  start_time: string;
  end_time: string;
  location: string;
  color: string;
  valid_from?: string | null;
  valid_until?: string | null;
}

export interface WeekChange {
  id: string;
  date: string;
  title: string;
  category: string;
  start_time: string;
  end_time: string;
  location: string;
}

/** "수학여행 (2/3일)" for events that span several days. */
export const blockTitle = (b: { title: string; dayIndex?: number; dayCount?: number }) =>
  b.dayCount && b.dayCount > 1 ? `${b.title} (${b.dayIndex}/${b.dayCount}일)` : b.title;

export interface Block {
  allDayTask?: boolean;
  material_id?: string | null;
  vocab_book_id?: string | null;
  range?: string | null;
  adjusted?: boolean;
  kind: 'lesson' | 'recurring' | 'change' | 'task' | 'external' | 'lunch' | 'session' | 'assessment' | 'academic' | 'meal' | 'trip' | 'missed';
  id: string;
  title: string;
  start: number | null;
  end: number | null;
  category?: string;
  period?: number;
  week_pattern?: 'every' | 'A' | 'B';
  grade_level?: number | null;
  class_name?: string;
  room?: string;
  location?: string;
  color?: string;
  cancelled?: boolean;
  /** The 휴강 entry that cancels this lesson (delete it to bring the class back). */
  cancelEntryId?: string;
  /** The school timetable differs from my usual one for this lesson. */
  changed?: boolean;
  was?: string;
  assessmentId?: string;
  /** 수행평가 차시 held in this lesson. */
  note?: string;
  sessionDone?: boolean;
  completed?: boolean;
  priority?: Priority;
  source?: string;
  duration?: number;
  /** Multi-day calendar events: which day of how many this is. */
  dayIndex?: number;
  dayCount?: number;
}

export interface TimetableChange {
  period: number;
  type: 'changed' | 'added' | 'removed' | 'event';
  subject: string;
  was: string;
}

export const changeText = (c: TimetableChange) =>
  c.type === 'event' ? c.subject : c.type === 'removed' ? `${c.was} 수업 없음` : c.type === 'added' ? `${c.subject} 추가` : `${c.was} → ${c.subject}`;

export interface FreePeriod {
  period: number;
  start_time: string;
  end_time: string;
}

export interface Day {
  date: string;
  weekday: number;
  blocks: Block[];
  allDay: Block[];
  timetableChanges: TimetableChange[];
  free: [number, number][];
  freeMinutes: number;
}

export type BlockType = 'text' | 'h1' | 'h2' | 'h3' | 'todo' | 'bullet' | 'number' | 'quote' | 'callout' | 'code' | 'divider' | 'file' | 'page' | 'summary' | 'recent' | 'tasks' | 'video' | 'bookmark';
export type BlockColor = 'gray' | 'brown' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'red';
export type BlockSize = '' | 's' | 'l' | 'xl';
/** One block of a project page body. */
export interface PageBlock {
  id: string;
  type: BlockType;
  text: string;
  checked: boolean;
  /** Text size; '' is normal. */
  size?: BlockSize;
  /** Text colour and highlight (background) colour; '' is none. */
  color?: BlockColor | '';
  bg?: BlockColor | '';
  /** For a 'file' block: the file it opens (text keeps its name). */
  fileId?: string;
  /** For a 'page' block: the project it links to (text keeps its title). */
  pageId?: string;
}

export interface Project {
  id: string;
  title: string;
  icon?: string;
  /** The page body. Only sent with a single project, not in the list. */
  content?: PageBlock[];
  /** Shared by link (list only; the detail carries share_token). */
  shared?: boolean;
  description: string;
  category: string;
  color: string;
  start_date: string;
  due_date: string | null;
  progress: number;
  status: 'active' | 'paused' | 'done';
  pinned: boolean;
  /** Set while the project is shared by link; the link is /p/<token>. */
  share_token?: string | null;
  log_count?: number;
  last_log?: string | null;
  file_count?: number;
  open_tasks?: number;
}

export interface ProjectLog {
  id: string;
  project_id: string;
  log_date: string;
  kind: 'note' | 'code';
  title: string;
  language: string;
  note: string;
  content?: PageBlock[];
  progress: number | null;
  created_at: string;
  updated_at?: string;
}

export interface FileItem {
  id: string;
  project_id: string | null;
  assessment_id: string | null;
  original_name: string;
  mime_type: string;
  size: number;
  kind: 'general' | 'notice' | 'report' | 'photo' | 'drawing';
  folder: string;
  created_at: string;
  extension: string;
  drive_link: string;
  /** Old file stored on the server rather than in Drive. */
  legacy: boolean;
  drive_owned: boolean;
}

export type AssessmentKind = 'performance' | 'exam' | 'other';

export interface Assessment {
  id: string;
  kind: AssessmentKind;
  title: string;
  subject: string;
  class_label: string;
  description: string;
  school_year: number;
  semester: number;
  start_date: string | null;
  deadline: string | null;
  weight: number;
  progress: number;
  status: 'in_progress' | 'submitted';
  score: number | null;
  report_required: boolean;
  file_count?: number;
  notice_count?: number;
  task_count?: number;
  task_done?: number;
}

export interface AssessmentSession {
  id: string;
  session_no: number;
  date: string;
  period: number | null;
  memo: string;
  done: boolean;
}

export interface RubricCriterion {
  criterion: string;
  levels: { label: string; points: number }[];
}

export interface GradeItem {
  id: string;
  name: string;
  kind: 'written' | 'performance';
  weight: number;
  max_score: number;
  rubric: RubricCriterion[];
  sort: number;
  assessment_id?: string | null;
}

export interface GradeStudent {
  id: string;
  number: number | null;
  name: string;
  note: string;
}

export interface GradeScore {
  student_id: string;
  item_id: string;
  score: number | null;
  rubric_levels: Record<string, number>;
}

export type Scale = 'A-E' | 'A-C' | 'P/F';

export interface Gradebook {
  id: string;
  title: string;
  subject: string;
  school_year: number;
  semester: number;
  class_label: string;
  scale: Scale;
  cutoffs: Record<string, number>;
  round_digits: number;
  updated_at: string;
  item_count?: number;
  student_count?: number;
  weightSum?: number;
  summary?: Computed['summary'];
  distribution?: Record<string, number>;
}

export interface Computed {
  weightSum: number;
  weightsValid: boolean;
  rows: {
    student_id: string;
    cells: Record<string, { raw: number | null; max: number; converted: number | null }>;
    total: number;
    percent: number;
    complete: boolean;
    letter: string | null;
    rank: number | null;
  }[];
  itemStats: { item_id: string; max: number; count: number; average: number | null; highest: number | null; lowest: number | null }[];
  distribution: Record<string, number>;
  summary: { students: number; complete: number; average: number | null; highest: number | null; lowest: number | null };
}

export interface GradebookFull {
  book: Gradebook;
  items: GradeItem[];
  students: GradeStudent[];
  scores: GradeScore[];
  computed: Computed;
}

export interface Stroke {
  tool: 'pen' | 'marker' | 'eraser';
  color: string;
  size: number;
  points: [number, number, number?][];
}

export interface Drawing {
  width: number;
  height: number;
  background: 'blank' | 'grid' | 'lines';
  strokes: Stroke[];
}

export type MemoColor = 'plain' | 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface Memo {
  id: string;
  title: string;
  body: string;
  color: MemoColor;
  pinned: boolean;
  drawing: Drawing | null;
  project_id: string | null;
  updated_at: string;
  has_drawing?: boolean;
}

export interface Dashboard {
  today: string;
  monday: string;
  sunday: string;
  todayTasks: Task[];
  overdue: Task[];
  upcoming: Assessment[];
  projects: Project[];
  memos: Memo[];
  weekChanges: WeekChange[];
  counts: { files: number; week_open: number; week_done: number; active_projects: number };
  recentFiles: FileItem[];
}

export interface SearchResult {
  type: 'task' | 'project' | 'assessment' | 'memo' | 'file' | 'gradebook';
  id: string;
  title: string;
  sub: string;
  done?: boolean;
}

export interface MailSummary {
  id: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  unread: boolean;
}

export interface MailMessage {
  id: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  body: string;
  attachments: { name: string; size: number; attachmentId?: string | null }[];
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  modifiedTime: string;
  webViewLink: string;
  folder: boolean;
}

export interface Passkey {
  id: string;
  name: string;
  device_type: string | null;
  backed_up: boolean;
  created_at: string;
  last_used_at: string | null;
}

export interface StudySession {
  id: string;
  subject: string;
  task_id: string | null;
  started_at: string;
  ended_at: string;
  minutes: number;
  date: string;
  mode: 'stopwatch' | 'pomodoro' | 'manual';
  focus?: import('./studyWatch').WatchReport | null;
}

export interface StudyStats {
  today: string;
  todayMinutes: number;
  goalMinutes: number;
  todaySubjects: { subject: string; minutes: number }[];
  weekSubjects: { subject: string; minutes: number }[];
  weekMinutes: number;
  days: { date: string; minutes: number }[];
  streak: number;
}

export interface Dday {
  id: string;
  title: string;
  date: string;
  pinned: boolean;
}

export interface DailyNote {
  date: string;
  note: { mood: number | null; reflection: string } | null;
  done: { id: string; title: string }[];
  open: { id: string; title: string; due_date: string }[];
  studyMinutes: number;
}

export interface QuickLink {
  id: string;
  title: string;
  url: string;
  sort: number;
}
