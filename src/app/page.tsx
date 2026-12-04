'use client';
// v2026-06-12
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { AppIcons } from './components/Icons';
import { usePremium } from './components/Premium';
import { setNativeAppIcon } from './components/AppIcon';
import { updateWidgetData, getPendingWidgetActions } from './components/WidgetData';
import { getPendingWatchTasks, updateWatchThemeColor } from './components/WatchBridge';
import { setShopGeofences, setTaskLocationGeofences, setForgetAlertGeofences, checkGeofencePermissions, ensureGeofencePermission, getPendingGeofenceAction, getFiredTaskLocationIds, getNativeCurrentLocation, openAppSettings } from './components/Geofence';
import { scheduleInactivityReminder, cancelInactivityReminder } from './components/Inactivity';
import { notify, requestNotifyPermission, syncTaskAlerts, syncFreeSlotAlerts, syncShopNotifs, syncLaterStaleAlerts, syncWakeCheckins, syncDeadlineAlerts, syncFollowUpAlerts, isNative, isAndroid } from './components/LocalNotify';
import { voiceInputSupported, ensureVoiceInputPermission, startVoiceInput, stopVoiceInput, onVoiceInputFinished, onVoiceLevelUpdate } from './components/VoiceInput';
import { getAppVersion } from './components/AppVersion';
import { logAnalyticsEvent } from './components/Analytics';
import { isDevModeUnlocked, DEV_MODE_UNLOCKED_KEY, getDevPremiumOverride, setDevPremiumOverride, isDevDenied, DEV_LOCATION_DENIED_KEY, DEV_NOTIF_DENIED_KEY } from './components/DevMode';
import { signInWithGoogle, signInWithApple, signOutCloud, onCloudAuthChange, consumeRedirectResult, migrateLocalDataToCloud, hasMigratedThisDevice, pushIdCollectionDiff, subscribeIdCollection, pushSettings, subscribeSettings, deleteAccountAndData, type CloudUser, type LocalDataForMigration, type CloudAnnouncement } from './components/Cloud';
import { loadAnnouncements, pickAnnouncementText, getLastSeenAnnouncementDate, markAnnouncementsSeen, hasUnreadAnnouncements as computeHasUnreadAnnouncements, initAnnouncementsSeenIfFirstRun } from './components/Announcements';
import { App as CapApp } from '@capacitor/app';
import ProductTour from './components/ProductTour';
import Welcome from './components/Welcome';
import { useI18n, type Language, type LanguagePref, type StringKey } from './components/I18n';

// ── キーボード高さの共有トラッカー ───────────────────────────────────────────────
// TaskModalが開くたびに@capacitor/keyboardの動的importを個別に行うと、タスクモーダルは
// 開いた瞬間にタスク名欄へ自動フォーカスしキーボードがほぼ即座に開くため、「JS側の
// 動的importが解決してkeyboardWillShowリスナーを登録し終える」より先に「ネイティブの
// キーボード表示アニメーションが開始してkeyboardWillShowイベントが発火する」方が早く
// なることがあり、最初の1回のイベントを取りこぼす実機不具合があった（取りこぼすと
// キーボード高さが0のまま＝モーダルの白コンテンツの高さ計算にキーボード分が
// 反映されず、メモ・削除ボタン等がキーボードの裏に隠れて見えなくなる。タスク名を
// 入力すると直る＝入力時に偶然発生する別のkeyboardWillShow/DidShow相当のイベントで
// 初めて正しく捕捉できていたため、と判明）。この競合を構造的に無くすため、
// アプリ起動時に一度だけリスナーを登録し、常に最新のキーボード高さを保持する
// モジュールスコープの共有変数にした。TaskModal側は動的importをせず、この値を
// 直接読むだけにする（読む時点で登録済みなので取りこぼしようがない）
let sharedKeyboardHeight = 0;
const keyboardHeightListeners = new Set<()=>void>();
function setSharedKeyboardHeight(h:number){
  sharedKeyboardHeight = h;
  keyboardHeightListeners.forEach(fn=>fn());
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface CustomRec {
  frequency: 'day'|'week'|'month'|'year'|'hour';
  interval: number;
  weekdays?: number[];           // 0=日…6=土
  monthlyType?: 'date'|'weekday';
  dayOfMonth?: number|'last';
  weekNumber?: number|'last';    // 1–4 | 'last'
  weekday?: number;              // 0–6
  yearMonth?: number;            // 1–12
  yearDay?: number;              // 1–31, 0=月末
  endType: 'never'|'date'|'count';
  endDate?: string;
  endCount?: number;
}

interface Task {
  id: string;
  name: string;
  startTime: string | null;
  duration: number;           // 0 = なし
  memo: string;
  icon: string;
  completed: boolean;
  date: string;
  isLater: boolean;
  recurrence?: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom' | null;
  customRec?: CustomRec;
  pinned?: boolean;
  tags?: string[];
  notifications?: number[];     // 開始何分前 (0=開始時, 1440=前日)
  incompleteReminder?: boolean;
  category?: string;
  postponedCount?: number;
  lastPostponedDate?: string;
  laterSince?: string;  // あとでやるに入った日時（ISO文字列）。放置通知の起点
  color?: string;
  subtasks?: {id:string;name:string;completed:boolean}[];
  userId?: string;  // future: cloud sync owner
  allDay?: boolean;
  deadlineAt?: string;   // 締切日時（ISO文字列 "YYYY-MM-DDTHH:mm"）。PRO機能
  deadlineNotify?: 'week'|'3days'|'dayBefore'|'sameDay'|'auto';
  locationNotify?: boolean;               // 「あとでやる」の場所通知 ON/OFF。PRO機能
  location?: { name:string; lat:number; lng:number };  // 選択した場所
  completedAt?: string;  // 完了した日時（ISO文字列）。「あとでやる」完了済みの7日後自動削除の起点
  address?: string;  // タスクの住所（表示用の自由入力文字列。通知・ジオフェンスとは無関係）
  seriesId?: string;  // 繰り返しタスクのシリーズ識別子（作成時に発行、以後不変）。
                       // 「すべての予定を変更/削除」等の一致判定に使う。無い場合は
                       // レガシーデータとして 名前+繰り返し設定+開始時刻 で判定する
  noComplete?: boolean;  // true: 完了チェックを持たない記録専用の項目（起床・出勤等）。
                          // 時間が過ぎても未完了扱いにしない・放置通知/朝の未完了移動の対象外
  // 経過確認フォローアップ（完了したタスクについて、後日様子を確認したいケース向け）
  followUpEnabled?: boolean;        // タスク作成時に設定。完了時にフォローアップタスクを自動生成するか
  followUpNote?: string;            // フォローアップの内容（自由入力・任意）。未入力ならfollowUpDefaultName
  followUpDays?: 1|3|7;             // プリセットのタイミング（完了日からの日数）。followUpCustomDate優先
  followUpCustomDate?: string;      // カスタム指定時の日時（ISO文字列）。設定時はfollowUpDaysより優先
  followUpSourceId?: string;        // このタスク自身が生成されたフォローアップタスクである場合、元タスクのID
  followUpRevealAt?: string;        // フォローアップタスクの目安の確認日時（ISO文字列）。「経過確認」リマインダー通知の発火時刻にのみ使う（一覧への表示は完了と同時）
}

type FontSize = 'small'|'standard'|'large'|'xlarge';
// 本文の--text-deltaと同じ値。テキストに隣接する小さい装飾アイコン（空き時間の時計・
// 締切の旗など）は通常アイコンサイズ固定の対象だが、これらは文章の一部のように隣接テキストと
// セットで読まれるため、文字サイズ設定に合わせて一緒に拡大しないと隣のテキストだけ大きくなり
// 相対的にアイコンが小さすぎて見える不具合があった。ナビゲーション等の固定アイコンには使わない。
const FONT_SIZE_ICON_DELTA:Record<FontSize,number> = {small:-1,standard:0,large:2,xlarge:4};
interface Settings { wakeTime: string; sleepTime: string; keepIncomplete?: boolean; showFreeCard?: boolean; freeCardMinMin?: number; wakeColor?:string; sleepColor?:string; theme?:string; appIcon?:string; notificationsEnabled?:boolean; laterReminderHours?: number; appInactivityHours?: number; weekStartsOn?: 0|1; fontSize?: FontSize; freeSlotNotifyEnabled?:boolean; wakeCheckinEnabled?:boolean; }
// 「おすすめ機能」表示の判定に使う端末内の利用履歴（未使用の機能を段階的に紹介するため）
interface FeatureUsage {
  installedAt: string;
  shoppingListUsedAt?: string;
  locationReminderUsedAt?: string;
  repeatTaskUsedAt?: string;
  lastRecommendationShownAt?: string;
}
interface RecommendationState { shownCount: number; lastShownAt?: string; dismissedAt?: string; }
type RecommendationId = 'shoppingList'|'locationReminder'|'repeatTask';
interface RecommendationDef {
  id: RecommendationId;
  usedKey: keyof Omit<FeatureUsage,'installedAt'|'lastRecommendationShownAt'>;
  title: StringKey; body: StringKey; cta: StringKey;
  requiresLocationPermission?: boolean;
}
// 対象機能を増やす時はここに追記するだけでよい（優先順位はこの並び順）。title/body/ctaはtr()で参照するStringKey
const RECOMMENDATION_DEFS: RecommendationDef[] = [
  { id:'shoppingList', usedKey:'shoppingListUsedAt', title:'recommendShoppingListTitle', body:'recommendShoppingListBody', cta:'recommendCta' },
  { id:'locationReminder', usedKey:'locationReminderUsedAt', title:'recommendLocationTitle', body:'recommendLocationBody', cta:'recommendCta', requiresLocationPermission:true },
  { id:'repeatTask', usedKey:'repeatTaskUsedAt', title:'recommendRepeatTitle', body:'recommendRepeatBody', cta:'recommendCta' },
];

// アップデート後、既存ユーザーが次にアプリを開いた時だけ1回出す「新機能のお知らせ」ポップアップ。
// 新しいお知らせを追加する時はここに1件追記するだけでよい（表示順はこの並び順、1回の起動で
// 1件だけ・まだ見ていない最初の1件を表示する。見た/閉じたidはANNOUNCEMENTS_SEEN_KEYに貯まる）
type UpdateAnnouncementAction = 'account';
interface UpdateAnnouncementDef {
  id: string;
  title: StringKey; body: StringKey; cta: StringKey;
  action: UpdateAnnouncementAction;
}
const UPDATE_ANNOUNCEMENT_DEFS: UpdateAnnouncementDef[] = [
  { id:'cloudSync', title:'syncAnnounceTitle', body:'syncAnnounceBody', cta:'syncAnnounceCta', action:'account' },
];
function getSeenAnnouncementIds(): string[] {
  try { return JSON.parse(localStorage.getItem(ANNOUNCEMENTS_SEEN_KEY) ?? '[]') as string[]; } catch { return []; }
}
function markAnnouncementSeen(id: string) {
  const seen = getSeenAnnouncementIds();
  if (!seen.includes(id)) localStorage.setItem(ANNOUNCEMENTS_SEEN_KEY, JSON.stringify([...seen, id]));
}
function nextUnseenAnnouncement(): UpdateAnnouncementDef | null {
  const seen = getSeenAnnouncementIds();
  return UPDATE_ANNOUNCEMENT_DEFS.find(a => !seen.includes(a.id)) ?? null;
}
const daysBetween=(fromMs:number,toMs:number):number=>(toMs-fromMs)/86400000;
interface FreeSlot  { start: string; end: string; min: number; }
interface ShopItem  { id: string; name: string; checked: boolean; purchasedAt?: string; }
interface ShopNotifSetting { id: string; days: number[]; time: string; enabled: boolean; }
interface ShopLocation { id: string; name: string; lat: number; lng: number; radius: 100|300|500; enabled: boolean; }
// 忘れ物防止アラート（PRO機能）。「あとでやる」とは独立した機能。weekdaysは0=日〜6=土、
// timeStart/timeEndは省略可（両方空なら終日対象）。初回実装では退出(Exit)トリガーのみ対応
interface ForgetAlert {
  id: string; name: string; location: { name:string; lat:number; lng:number }; radius: 100|300|500;
  trigger: 'enter'|'exit';
  weekdays: number[]; timeStart?: string; timeEnd?: string; enabled: boolean; items: string[];
}
interface TagDef    { name: string; color: string; }
interface MoveHistory { id: string; date: string; taskNames: string[]; }
interface CustomTab  { id: string; name: string; showInAll?: boolean; }
interface BulkHistoryEntry { id:string; name:string; startTime:string; endTime:string; dates:string[]; taskIds:string[]; registeredAt:string; icon?:string; color?:string; }
interface LifePattern { id:string; name:string; wakeTime:string; sleepTime:string; color:string; }

type TaskMode = 'later' | 'scheduled' | 'recurring' | 'allday';

// ── Constants ─────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS: Settings = { wakeTime: '07:00', sleepTime: '23:00' };
const TASKS_KEY    = 'tl-tasks-v2';
const SETTINGS_KEY = 'tl-settings-v2';
const SHOP_KEY     = 'tl-shop-v1';
const TAGS_KEY     = 'tl-tags-v1';
const HISTORY_KEY      = 'tl-history-v1';
const CUSTOM_TABS_KEY  = 'tl-custom-tabs-v1';
const BULK_HIST_KEY        = 'tl-bulk-hist-v1';
const DAY_SETTINGS_KEY     = 'tl-day-settings-v1';
const LIFE_PATTERNS_KEY    = 'tl-life-patterns-v1';
const PATTERN_OVERRIDES_KEY= 'tl-pattern-overrides-v1';
const MORNING_SNOOZE_KEY = 'tl-morning-snooze-v1'; // stores snooze timestamp (ms)
const SHOP_NOTIF_KEY    = 'tl-shop-notif-v1';
const SHOP_LOC_KEY      = 'tl-shop-loc-v1';
const FORGET_ALERTS_KEY = 'tl-forget-alerts-v1';
const NOTIF_ASKED_KEY   = 'tl-notif-asked-v1';
const WAKESLEEP_ASKED_KEY = 'tl-wakesleep-asked-v1';
const FEATURE_USAGE_KEY = 'tl-feature-usage-v1';
const RECOMMEND_STATE_KEY = 'tl-recommend-state-v1';
const TOUR_COMPLETED_KEY = 'tl-product-tour-completed-v1';
// 新機能お知らせポップアップ（アップデート後に既存ユーザーへ1回だけ表示するもの）の
// 「見た？」状態。IDの配列で保存し、新しいお知らせを追加するたびにUPDATE_ANNOUNCEMENT_DEFSへ
// 1件追記するだけで対応できるようにしてある（キー自体は増やさない）
const ANNOUNCEMENTS_SEEN_KEY = 'tl-announcements-seen-v1';
const LATER_NOTIFIED_KEY = 'tl-later-notified-v1';
const TASK_ALERT_FIRED_KEY = 'tl-task-alert-fired-v1';
const DEADLINE_ALERT_FIRED_KEY = 'tl-deadline-alert-fired-v1';
const FOLLOW_UP_ALERT_FIRED_KEY = 'tl-followup-alert-fired-v1';
const WAKE_CHECKIN_NOTIF_KEY = 'tl-wake-checkin-notif-v1';
const LATER_REMINDER_OPTS = [{v:0,l:'オフ'},{v:1,l:'1時間'},{v:3,l:'3時間'},{v:6,l:'6時間'},{v:12,l:'12時間'},{v:24,l:'1日'},{v:48,l:'2日'},{v:72,l:'3日'}];
const LATER_REMINDER_OPTS_EN = [{v:0,l:'Off'},{v:1,l:'1h'},{v:3,l:'3h'},{v:6,l:'6h'},{v:12,l:'12h'},{v:24,l:'1d'},{v:48,l:'2d'},{v:72,l:'3d'}];
const LATER_REMINDER_OPTS_KO = [{v:0,l:'꺼짐'},{v:1,l:'1시간'},{v:3,l:'3시간'},{v:6,l:'6시간'},{v:12,l:'12시간'},{v:24,l:'1일'},{v:48,l:'2일'},{v:72,l:'3일'}];
const LATER_REMINDER_OPTS_ZH_TW = [{v:0,l:'關閉'},{v:1,l:'1小時'},{v:3,l:'3小時'},{v:6,l:'6小時'},{v:12,l:'12小時'},{v:24,l:'1天'},{v:48,l:'2天'},{v:72,l:'3天'}];
const LATER_REMINDER_OPTS_ES = [{v:0,l:'Desactivado'},{v:1,l:'1 h'},{v:3,l:'3 h'},{v:6,l:'6 h'},{v:12,l:'12 h'},{v:24,l:'1 día'},{v:48,l:'2 días'},{v:72,l:'3 días'}];
const LATER_REMINDER_OPTS_PT = [{v:0,l:'Desativado'},{v:1,l:'1 h'},{v:3,l:'3 h'},{v:6,l:'6 h'},{v:12,l:'12 h'},{v:24,l:'1 dia'},{v:48,l:'2 dias'},{v:72,l:'3 dias'}];
const LATER_REMINDER_OPTS_VI = [{v:0,l:'Tắt'},{v:1,l:'1 giờ'},{v:3,l:'3 giờ'},{v:6,l:'6 giờ'},{v:12,l:'12 giờ'},{v:24,l:'1 ngày'},{v:48,l:'2 ngày'},{v:72,l:'3 ngày'}];
const LATER_REMINDER_OPTS_TH = [{v:0,l:'ปิด'},{v:1,l:'1 ชม.'},{v:3,l:'3 ชม.'},{v:6,l:'6 ชม.'},{v:12,l:'12 ชม.'},{v:24,l:'1 วัน'},{v:48,l:'2 วัน'},{v:72,l:'3 วัน'}];
const LATER_REMINDER_OPTS_ID = [{v:0,l:'Nonaktif'},{v:1,l:'1 jam'},{v:3,l:'3 jam'},{v:6,l:'6 jam'},{v:12,l:'12 jam'},{v:24,l:'1 hari'},{v:48,l:'2 hari'},{v:72,l:'3 hari'}];
const APP_INACTIVITY_OPTS = [{v:0,l:'オフ'},{v:6,l:'6時間'},{v:12,l:'12時間'},{v:24,l:'1日'},{v:48,l:'2日'},{v:72,l:'3日'}];
const APP_INACTIVITY_OPTS_EN = [{v:0,l:'Off'},{v:6,l:'6h'},{v:12,l:'12h'},{v:24,l:'1d'},{v:48,l:'2d'},{v:72,l:'3d'}];
const APP_INACTIVITY_OPTS_KO = [{v:0,l:'꺼짐'},{v:6,l:'6시간'},{v:12,l:'12시간'},{v:24,l:'1일'},{v:48,l:'2일'},{v:72,l:'3일'}];
const APP_INACTIVITY_OPTS_ZH_TW = [{v:0,l:'關閉'},{v:6,l:'6小時'},{v:12,l:'12小時'},{v:24,l:'1天'},{v:48,l:'2天'},{v:72,l:'3天'}];
const APP_INACTIVITY_OPTS_ES = [{v:0,l:'Desactivado'},{v:6,l:'6 h'},{v:12,l:'12 h'},{v:24,l:'1 día'},{v:48,l:'2 días'},{v:72,l:'3 días'}];
const APP_INACTIVITY_OPTS_PT = [{v:0,l:'Desativado'},{v:6,l:'6 h'},{v:12,l:'12 h'},{v:24,l:'1 dia'},{v:48,l:'2 dias'},{v:72,l:'3 dias'}];
const APP_INACTIVITY_OPTS_VI = [{v:0,l:'Tắt'},{v:6,l:'6 giờ'},{v:12,l:'12 giờ'},{v:24,l:'1 ngày'},{v:48,l:'2 ngày'},{v:72,l:'3 ngày'}];
const APP_INACTIVITY_OPTS_TH = [{v:0,l:'ปิด'},{v:6,l:'6 ชม.'},{v:12,l:'12 ชม.'},{v:24,l:'1 วัน'},{v:48,l:'2 วัน'},{v:72,l:'3 วัน'}];
const APP_INACTIVITY_OPTS_ID = [{v:0,l:'Nonaktif'},{v:6,l:'6 jam'},{v:12,l:'12 jam'},{v:24,l:'1 hari'},{v:48,l:'2 hari'},{v:72,l:'3 hari'}];

// テーマカラー — 将来的にここを差し替えるだけで全体の色が変わる
const THEME = {
  primary:       'var(--c-primary)',
  danger:        'var(--c-danger)',
  cardBg:        'var(--c-card-bg)',
  background:    'var(--c-background)',
  border:        'var(--c-border)',
  textPrimary:   'var(--c-text-primary)',
  textSecondary: 'var(--c-text-secondary)',
} as const;

const TAG_COLORS: {bg:string;text:string}[] = [
  {bg:'#FFD6E0',text:'#9B2335'},{bg:'#FFE4CC',text:'#9C4A20'},
  {bg:'#FFF3CC',text:'#7A5800'},{bg:'#E2F5CC',text:'#3A6B0E'},
  {bg:'#CCF0E8',text:'#0E5E47'},{bg:'#CCE8F5',text:'#0A4F76'},
  {bg:'#CCE0FF',text:'#1A3F9E'},{bg:'#E8CCFF',text:'#5B1F9E'},
  {bg:'#F0CCF5',text:'#7A1A8E'},
];
const getTagTextColor=(bg:string)=>TAG_COLORS.find(c=>c.bg===bg)?.text??'#374151';
const PX_PER_HOUR  = 40;
const PX_PER_MIN   = PX_PER_HOUR / 60;
const DAY_NAMES    = ['日','月','火','水','木','金','土'];
const DAY_NAMES_EN = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const DAY_NAMES_KO = ['일','월','화','수','목','금','토'];
const DAY_NAMES_ZH_TW = ['日','一','二','三','四','五','六'];
const DAY_NAMES_ES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DAY_NAMES_PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const DAY_NAMES_VI = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const DAY_NAMES_TH = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
const DAY_NAMES_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTH_NAMES_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const MONTH_NAMES_ES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const MONTH_NAMES_PT = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const MONTH_NAMES_TH = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
// タイ語の慣用的な月の省略表記（ヘッダーのように横幅が狭い場所でのみ使用。フルスペルはMONTH_NAMES_THのまま）
const MONTH_NAMES_TH_SHORT = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
const MONTH_NAMES_ID = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
// 韓国語・繁体字中国語は英語と違い月名を専用の単語で持たない（日本語と同じく「{n}月」の数字表記）ため、
// MONTH_NAMES_KO/MONTH_NAMES_ZH_TWのような配列は用意せず、呼び出し側で`${i+1}월`/`${i+1}月`のように組み立てる
const dayNameFor = (language:Language, i:number) => language==='ja'?DAY_NAMES[i]:language==='ko'?DAY_NAMES_KO[i]:language==='zh-TW'?DAY_NAMES_ZH_TW[i]:language==='es'?DAY_NAMES_ES[i]:language==='pt'?DAY_NAMES_PT[i]:language==='vi'?DAY_NAMES_VI[i]:language==='th'?DAY_NAMES_TH[i]:language==='id'?DAY_NAMES_ID[i]:DAY_NAMES_EN[i];
// 週の開始日設定（0=日曜始まり、1=月曜始まり）。カレンダー系グリッドはすべてこの2つのヘルパー経由で
// 曜日の並び・月初オフセットを揃える
const weekDayOrder = (weekStartsOn: 0|1): number[] => weekStartsOn===1 ? [1,2,3,4,5,6,0] : [0,1,2,3,4,5,6];
const monthFirstOffset = (jsDay: number, weekStartsOn: 0|1): number => weekStartsOn===1 ? (jsDay+6)%7 : jsDay;
const DUR_OPTS     = [
  {v:0,l:'なし'},
  {v:5,l:'5分'},{v:10,l:'10分'},{v:15,l:'15分'},{v:20,l:'20分'},{v:30,l:'30分'},{v:45,l:'45分'},
  {v:60,l:'1時間'},{v:90,l:'1時間半'},{v:120,l:'2時間'},
  {v:180,l:'3時間'},{v:240,l:'4時間'},{v:300,l:'5時間'},
];
const DUR_OPTS_EN  = [
  {v:0,l:'None'},
  {v:5,l:'5m'},{v:10,l:'10m'},{v:15,l:'15m'},{v:20,l:'20m'},{v:30,l:'30m'},{v:45,l:'45m'},
  {v:60,l:'1h'},{v:90,l:'1.5h'},{v:120,l:'2h'},
  {v:180,l:'3h'},{v:240,l:'4h'},{v:300,l:'5h'},
];
const DUR_OPTS_KO  = [
  {v:0,l:'없음'},
  {v:5,l:'5분'},{v:10,l:'10분'},{v:15,l:'15분'},{v:20,l:'20분'},{v:30,l:'30분'},{v:45,l:'45분'},
  {v:60,l:'1시간'},{v:90,l:'1시간 30분'},{v:120,l:'2시간'},
  {v:180,l:'3시간'},{v:240,l:'4시간'},{v:300,l:'5시간'},
];
const DUR_OPTS_ZH_TW  = [
  {v:0,l:'無'},
  {v:5,l:'5分鐘'},{v:10,l:'10分鐘'},{v:15,l:'15分鐘'},{v:20,l:'20分鐘'},{v:30,l:'30分鐘'},{v:45,l:'45分鐘'},
  {v:60,l:'1小時'},{v:90,l:'1.5小時'},{v:120,l:'2小時'},
  {v:180,l:'3小時'},{v:240,l:'4小時'},{v:300,l:'5小時'},
];
const DUR_OPTS_ES  = [
  {v:0,l:'Ninguna'},
  {v:5,l:'5 min'},{v:10,l:'10 min'},{v:15,l:'15 min'},{v:20,l:'20 min'},{v:30,l:'30 min'},{v:45,l:'45 min'},
  {v:60,l:'1 h'},{v:90,l:'1.5 h'},{v:120,l:'2 h'},
  {v:180,l:'3 h'},{v:240,l:'4 h'},{v:300,l:'5 h'},
];
const DUR_OPTS_PT  = [
  {v:0,l:'Nenhuma'},
  {v:5,l:'5 min'},{v:10,l:'10 min'},{v:15,l:'15 min'},{v:20,l:'20 min'},{v:30,l:'30 min'},{v:45,l:'45 min'},
  {v:60,l:'1 h'},{v:90,l:'1,5 h'},{v:120,l:'2 h'},
  {v:180,l:'3 h'},{v:240,l:'4 h'},{v:300,l:'5 h'},
];
const DUR_OPTS_VI  = [
  {v:0,l:'Không'},
  {v:5,l:'5 phút'},{v:10,l:'10 phút'},{v:15,l:'15 phút'},{v:20,l:'20 phút'},{v:30,l:'30 phút'},{v:45,l:'45 phút'},
  {v:60,l:'1 giờ'},{v:90,l:'1,5 giờ'},{v:120,l:'2 giờ'},
  {v:180,l:'3 giờ'},{v:240,l:'4 giờ'},{v:300,l:'5 giờ'},
];
const DUR_OPTS_TH  = [
  {v:0,l:'ไม่มี'},
  {v:5,l:'5 นาที'},{v:10,l:'10 นาที'},{v:15,l:'15 นาที'},{v:20,l:'20 นาที'},{v:30,l:'30 นาที'},{v:45,l:'45 นาที'},
  {v:60,l:'1 ชม.'},{v:90,l:'1.5 ชม.'},{v:120,l:'2 ชม.'},
  {v:180,l:'3 ชม.'},{v:240,l:'4 ชม.'},{v:300,l:'5 ชม.'},
];
const DUR_OPTS_ID  = [
  {v:0,l:'Tidak ada'},
  {v:5,l:'5 mnt'},{v:10,l:'10 mnt'},{v:15,l:'15 mnt'},{v:20,l:'20 mnt'},{v:30,l:'30 mnt'},{v:45,l:'45 mnt'},
  {v:60,l:'1 jam'},{v:90,l:'1,5 jam'},{v:120,l:'2 jam'},
  {v:180,l:'3 jam'},{v:240,l:'4 jam'},{v:300,l:'5 jam'},
];
const NOTIF_OPTS   = [{v:0,l:'開始時'},{v:5,l:'5分前'},{v:10,l:'10分前'},{v:15,l:'15分前'},{v:30,l:'30分前'},{v:60,l:'1時間前'},{v:1440,l:'前日'}];
const NOTIF_OPTS_EN= [{v:0,l:'At start'},{v:5,l:'5m before'},{v:10,l:'10m before'},{v:15,l:'15m before'},{v:30,l:'30m before'},{v:60,l:'1h before'},{v:1440,l:'1 day before'}];
const NOTIF_OPTS_KO= [{v:0,l:'시작 시'},{v:5,l:'5분 전'},{v:10,l:'10분 전'},{v:15,l:'15분 전'},{v:30,l:'30분 전'},{v:60,l:'1시간 전'},{v:1440,l:'하루 전'}];
const NOTIF_OPTS_ZH_TW= [{v:0,l:'開始時'},{v:5,l:'5分鐘前'},{v:10,l:'10分鐘前'},{v:15,l:'15分鐘前'},{v:30,l:'30分鐘前'},{v:60,l:'1小時前'},{v:1440,l:'前一天'}];
const NOTIF_OPTS_ES= [{v:0,l:'Al inicio'},{v:5,l:'5 min antes'},{v:10,l:'10 min antes'},{v:15,l:'15 min antes'},{v:30,l:'30 min antes'},{v:60,l:'1 h antes'},{v:1440,l:'1 día antes'}];
const NOTIF_OPTS_PT= [{v:0,l:'No início'},{v:5,l:'5 min antes'},{v:10,l:'10 min antes'},{v:15,l:'15 min antes'},{v:30,l:'30 min antes'},{v:60,l:'1 h antes'},{v:1440,l:'1 dia antes'}];
const NOTIF_OPTS_VI= [{v:0,l:'Khi bắt đầu'},{v:5,l:'trước 5 phút'},{v:10,l:'trước 10 phút'},{v:15,l:'trước 15 phút'},{v:30,l:'trước 30 phút'},{v:60,l:'trước 1 giờ'},{v:1440,l:'trước 1 ngày'}];
const NOTIF_OPTS_TH= [{v:0,l:'เมื่อเริ่ม'},{v:5,l:'ก่อน 5 นาที'},{v:10,l:'ก่อน 10 นาที'},{v:15,l:'ก่อน 15 นาที'},{v:30,l:'ก่อน 30 นาที'},{v:60,l:'ก่อน 1 ชม.'},{v:1440,l:'ก่อน 1 วัน'}];
const NOTIF_OPTS_ID= [{v:0,l:'Saat mulai'},{v:5,l:'5 mnt sebelum'},{v:10,l:'10 mnt sebelum'},{v:15,l:'15 mnt sebelum'},{v:30,l:'30 mnt sebelum'},{v:60,l:'1 jam sebelum'},{v:1440,l:'1 hari sebelum'}];
const durOptsFor = (language:Language) => language==='ja'?DUR_OPTS:language==='ko'?DUR_OPTS_KO:language==='zh-TW'?DUR_OPTS_ZH_TW:language==='es'?DUR_OPTS_ES:language==='pt'?DUR_OPTS_PT:language==='vi'?DUR_OPTS_VI:language==='th'?DUR_OPTS_TH:language==='id'?DUR_OPTS_ID:DUR_OPTS_EN;

const taskAlertBody = (startTime: string, offset: number, tr:(key:StringKey)=>string): string => {
  if(offset===0) return tr('notifTaskStartingSoon').replace('{time}',()=>startTime);
  if(offset===1440) return tr('notifTaskTomorrow').replace('{time}',()=>startTime);
  if(offset===60) return tr('notifTaskIn1Hour').replace('{time}',()=>startTime);
  return tr('notifTaskInMinutes').replace('{n}',()=>String(offset)).replace('{time}',()=>startTime);
};

// ── 締切管理（PRO機能）─────────────────────────────────────────────────────────
type DeadlineNotifyOpt = NonNullable<Task['deadlineNotify']>;
const DEADLINE_NOTIFY_OPTS: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'おまかせ'},{v:'week',l:'1週間前'},{v:'3days',l:'3日前'},{v:'dayBefore',l:'前日'},{v:'sameDay',l:'当日'},
];
const DEADLINE_NOTIFY_OPTS_EN: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'Auto'},{v:'week',l:'1 week before'},{v:'3days',l:'3 days before'},{v:'dayBefore',l:'The day before'},{v:'sameDay',l:'Same day'},
];
const DEADLINE_NOTIFY_OPTS_KO: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'자동'},{v:'week',l:'1주 전'},{v:'3days',l:'3일 전'},{v:'dayBefore',l:'하루 전'},{v:'sameDay',l:'당일'},
];
const DEADLINE_NOTIFY_OPTS_ZH_TW: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'自動'},{v:'week',l:'1週前'},{v:'3days',l:'3天前'},{v:'dayBefore',l:'前一天'},{v:'sameDay',l:'當天'},
];
const DEADLINE_NOTIFY_OPTS_ES: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'Automático'},{v:'week',l:'1 semana antes'},{v:'3days',l:'3 días antes'},{v:'dayBefore',l:'El día anterior'},{v:'sameDay',l:'El mismo día'},
];
const DEADLINE_NOTIFY_OPTS_PT: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'Automático'},{v:'week',l:'1 semana antes'},{v:'3days',l:'3 dias antes'},{v:'dayBefore',l:'No dia anterior'},{v:'sameDay',l:'No mesmo dia'},
];
const DEADLINE_NOTIFY_OPTS_VI: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'Tự động'},{v:'week',l:'1 tuần trước'},{v:'3days',l:'3 ngày trước'},{v:'dayBefore',l:'Hôm trước'},{v:'sameDay',l:'Cùng ngày'},
];
const DEADLINE_NOTIFY_OPTS_TH: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'อัตโนมัติ'},{v:'week',l:'1 สัปดาห์ก่อน'},{v:'3days',l:'3 วันก่อน'},{v:'dayBefore',l:'วันก่อนหน้า'},{v:'sameDay',l:'วันเดียวกัน'},
];
const DEADLINE_NOTIFY_OPTS_ID: {v:DeadlineNotifyOpt;l:string}[] = [
  {v:'auto',l:'Otomatis'},{v:'week',l:'1 minggu sebelum'},{v:'3days',l:'3 hari sebelum'},{v:'dayBefore',l:'Sehari sebelum'},{v:'sameDay',l:'Hari yang sama'},
];
// 「当日」通知を出す時刻（締切当日の朝）
const DEADLINE_SAMEDAY_HOUR = 9;

// ── 「あとでやる」場所通知（PRO機能）─────────────────────────────────────────────
const TASK_LOCATION_RADIUS_M = 200; // 初回実装では固定値
// CLLocationManagerが監視できるリージョンはアプリ全体で20件まで（買い物リストの場所通知と共有の予算）。
// 安全マージンを見て合計19件までに制限する
const MAX_MONITORED_REGIONS = 19;

interface DeadlineFire { key:string; fireMs:number; kind:'days'|'hours'|'today'|'exact'; amount:number; }
// deadlineNotify設定から、実際に発火させる時刻の一覧を計算する。
// 「おまかせ」は1週間前・3日前・前日・当日・5時間前・3時間前・1時間前・締切の8件をまとめて予約する
const computeDeadlineFires = (deadlineAt: string, opt: DeadlineNotifyOpt): DeadlineFire[] => {
  const deadlineMs = new Date(deadlineAt).getTime();
  const dateStr = deadlineAt.slice(0,10);
  const sameDayMs = new Date(`${dateStr}T${String(DEADLINE_SAMEDAY_HOUR).padStart(2,'0')}:00:00`).getTime();
  const fires: DeadlineFire[] = [];
  const addDays = (days:number,key:string)=>fires.push({key,fireMs:deadlineMs-days*86400000,kind:'days',amount:days});
  const addHours = (hours:number,key:string)=>fires.push({key,fireMs:deadlineMs-hours*3600000,kind:'hours',amount:hours});
  const addToday = ()=>fires.push({key:'sameDay',fireMs:sameDayMs,kind:'today',amount:0});
  const addExact = ()=>fires.push({key:'exact',fireMs:deadlineMs,kind:'exact',amount:0});
  if(opt==='week') addDays(7,'week');
  else if(opt==='3days') addDays(3,'3days');
  else if(opt==='dayBefore') addDays(1,'dayBefore');
  else if(opt==='sameDay') addToday();
  else if(opt==='auto'){ addDays(7,'week'); addDays(3,'3days'); addDays(1,'dayBefore'); addToday(); addHours(5,'5h'); addHours(3,'3h'); addHours(1,'1h'); addExact(); }
  return fires;
};
const deadlineAlertBody = (taskName:string, fire:DeadlineFire, tr:(key:StringKey)=>string): string => {
  if(fire.kind==='days') return tr('notifDeadlineDays').replace('{name}',()=>taskName).replace('{n}',()=>String(fire.amount));
  if(fire.kind==='hours') return tr('notifDeadlineHours').replace('{name}',()=>taskName).replace('{n}',()=>String(fire.amount));
  if(fire.kind==='today') return tr('notifDeadlineToday').replace('{name}',()=>taskName);
  return tr('notifDeadlineNow').replace('{name}',()=>taskName);
};
// タイムライン等での「締切まであとN日」表示用。日数は時刻を無視したカレンダー日数で計算するが、
// 当日（diff===0）だけは締切の時刻まで含めて「締切は本日の◯時」と表示する
const deadlineRemainLabel = (deadlineAt:string, lang:Language='ja'): string => {
  const deadlineDay = deadlineAt.slice(0,10);
  const diff = Math.round((new Date(deadlineDay+'T00:00:00').getTime()-new Date(todayStr()+'T00:00:00').getTime())/86400000);
  if(lang==='en'){
    if(diff<0) return `Overdue by ${-diff} day${-diff===1?'':'s'}`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `Due today at ${h}:${String(m).padStart(2,'0')}`;
    }
    return `Due in ${diff} day${diff===1?'':'s'}`;
  }
  if(lang==='ko'){
    if(diff<0) return `마감에서 ${-diff}일 초과`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return m>0?`마감은 오늘 ${h}시 ${m}분`:`마감은 오늘 ${h}시`;
    }
    return `마감까지 ${diff}일 남음`;
  }
  if(lang==='zh-TW'){
    if(diff<0) return `已超過截止日 ${-diff} 天`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return m>0?`截止日是今天 ${h}時${m}分`:`截止日是今天 ${h}時`;
    }
    return `距離截止日還有 ${diff} 天`;
  }
  if(lang==='es'){
    if(diff<0) return `Vencido hace ${-diff} día${-diff===1?'':'s'}`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `Vence hoy a las ${h}:${String(m).padStart(2,'0')}`;
    }
    return `Vence en ${diff} día${diff===1?'':'s'}`;
  }
  if(lang==='pt'){
    if(diff<0) return `Vencido há ${-diff} dia${-diff===1?'':'s'}`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `Vence hoje às ${h}:${String(m).padStart(2,'0')}`;
    }
    return `Vence em ${diff} dia${diff===1?'':'s'}`;
  }
  if(lang==='vi'){
    if(diff<0) return `Quá hạn ${-diff} ngày`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `Hạn chót là hôm nay lúc ${h}:${String(m).padStart(2,'0')}`;
    }
    return `Còn ${diff} ngày nữa đến hạn`;
  }
  if(lang==='th'){
    if(diff<0) return `เลยกำหนด ${-diff} วัน`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `ครบกำหนดวันนี้เวลา ${h}:${String(m).padStart(2,'0')}`;
    }
    return `เหลืออีก ${diff} วันถึงกำหนด`;
  }
  if(lang==='id'){
    if(diff<0) return `Terlambat ${-diff} hari`;
    if(diff===0){
      const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
      return `Jatuh tempo hari ini pukul ${h}:${String(m).padStart(2,'0')}`;
    }
    return `${diff} hari lagi jatuh tempo`;
  }
  if(diff<0) return `締切から${-diff}日超過`;
  if(diff===0){
    const [h,m]=deadlineAt.slice(11,16).split(':').map(Number);
    return m>0?`締切は本日の${h}時${m}分`:`締切は本日の${h}時`;
  }
  return `締切まであと${diff}日`;
};
// 締切ラベルの表示色: 超過・当日=赤、直近1〜3日=オレンジ（注意）、それ以外=グレー。
// 常に赤にすると余裕がある締切まで目立ってしまい緊急度のシグナルにならないため3段階にしている
const deadlineLabelColor = (deadlineAt:string): string => {
  const deadlineDay = deadlineAt.slice(0,10);
  const diff = Math.round((new Date(deadlineDay+'T00:00:00').getTime()-new Date(todayStr()+'T00:00:00').getTime())/86400000);
  if(diff<=0) return 'text-[#D97A7A]';
  if(diff<=3) return 'text-amber-600';
  return 'text-gray-400';
};

// ── Utils ─────────────────────────────────────────────────────────────────────

const toMin       = (t: string) => { const [h,m]=t.split(':').map(Number); return h*60+m; };

// 就寝〜起床の時間帯かどうか（就寝時刻が起床時刻より遅い＝日をまたぐケースを考慮）
const inSleepWindow = (nowM: number, wakeM: number, sleepM: number): boolean => {
  if(sleepM===wakeM) return false;
  if(sleepM>wakeM) return nowM>=sleepM||nowM<wakeM;
  return nowM>=sleepM&&nowM<wakeM;
};

// 発火予定時刻(ms)が就寝時間帯に重なる場合、起床時刻ちょうどに前倒しするのではなく、
// 起床時刻を起点として改めてhours時間分カウントし直す（就寝中はカウントが止まるイメージ。
// アプリ放置アラートと同じ設計。起床時刻ちょうどに前倒しすると、起床直後に間髪入れず
// 通知が来てしまい、また朝イチの起床チェックイン通知と同時刻に重なってしまうため）
const adjustFireForSleep = (fireMs: number, hours: number, wakeTime: string, sleepTime: string): number => {
  const d=new Date(fireMs);
  const m=d.getHours()*60+d.getMinutes();
  const wakeM=toMin(wakeTime), sleepM=toMin(sleepTime);
  if(!inSleepWindow(m,wakeM,sleepM)) return fireMs;
  const wakeDate=new Date(d);
  wakeDate.setHours(Math.floor(wakeM/60),wakeM%60,0,0);
  if(wakeDate.getTime()<=fireMs) wakeDate.setDate(wakeDate.getDate()+1);
  const adjusted=wakeDate.getTime()+hours*3600000;
  // hoursが起床〜就寝の間隔より長い設定だと、加算後もまだ就寝時間帯に重なることがある
  // （wakeTime+hoursの時刻は毎回同じなので、同じ調整を繰り返しても変わらない）。
  // その場合は起床時刻そのものにフォールバックする
  const adjD=new Date(adjusted);
  const adjM=adjD.getHours()*60+adjD.getMinutes();
  return inSleepWindow(adjM,wakeM,sleepM) ? wakeDate.getTime() : adjusted;
};

// 放置アラート（タスク放置・アプリ放置 共通）: 未解決なら何時間おきに再通知するか、最大何回まで予約するか
const STALE_REPEAT_HOURS = 6;
const STALE_MAX_REPEATS = 5;

// navigator.geolocation（WKWebView標準API）は実機で権限許可済みでもコールバックが
// 一切呼ばれずに固まることがある実際の不具合を確認したため、ネイティブでは
// CLLocationManager.requestLocation() を直接使うGeofencePluginのgetCurrentLocationを使う。
// Web/開発環境ではnavigator.geolocationにフォールバックする
const getCurrentCoords = (timeoutMs=10000): Promise<{lat:number;lng:number}|null> => {
  // GeofencePlugin.getCurrentLocation()がCLLocationManagerのdelegateコールバックを
  // 何らかの理由で一度も受け取れない場合、このPromiseは永久に解決されずボタンが
  // 「取得中...」のまま固まる不具合があった。Web版フォールバックと同じくタイムアウトで
  // 必ずnullへフォールバックさせる
  if(isNative()) return Promise.race([
    getNativeCurrentLocation(),
    new Promise<null>(resolve=>setTimeout(()=>resolve(null),timeoutMs)),
  ]);
  if(!navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve=>{
    let done=false;
    const failsafe=setTimeout(()=>{ if(done) return; done=true; resolve(null); },timeoutMs+2000);
    navigator.geolocation.getCurrentPosition(
      pos=>{ if(done) return; done=true; clearTimeout(failsafe); resolve({lat:pos.coords.latitude,lng:pos.coords.longitude}); },
      ()=>{ if(done) return; done=true; clearTimeout(failsafe); resolve(null); },
      {enableHighAccuracy:false,timeout:timeoutMs}
    );
  });
};
const fromMin     = (m: number) => `${String(Math.floor(m/60)%24).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`;
const dateToStr   = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const todayStr    = () => dateToStr(new Date());
const nowStr      = () => { const d=new Date(); return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
const shiftDate   = (s: string, n: number) => { const d=new Date(s+'T12:00:00'); d.setDate(d.getDate()+n); return dateToStr(d); };
const shiftMonthBy= (s: string, n: number) => { const d=new Date(s+'T12:00:00'); d.setMonth(d.getMonth()+n); return dateToStr(d); };
const shiftYearBy = (s: string, n: number) => { const d=new Date(s+'T12:00:00'); d.setFullYear(d.getFullYear()+n); return dateToStr(d); };
const uid         = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;
// 繰り返しタスクの「同じ回」判定。seriesId（作成時に割り当てる、以後不変のシリーズ識別子）が
// あればそれだけで判定する。無い場合（この仕組みを導入する前に作られたレガシーデータ）は
// 従来通り 名前+繰り返し設定+開始時刻 の一致で判定するが、相手が既にseriesIdを持つ場合
// （「この予定のみ変更」で切り離された回など）はレガシー判定に巻き込まない。
// 所要時間やメモ等、一致条件に含まれない項目だけを個別編集しても、次に別の回から
// 「すべての予定を変更」を押すとその個別編集が上書きされてしまう不具合があったため、
// 「この予定のみ変更」を選んだ回には必ずseriesIdを新規発行してシリーズから切り離し、
// 以後どの項目の一括変更からも除外されるようにしている
function sameRecurringSeries(t:Task, orig:Task): boolean {
  if(orig.seriesId) return t.seriesId===orig.seriesId;
  if(t.seriesId) return false;
  return t.name===orig.name && t.recurrence===orig.recurrence && t.startTime===orig.startTime;
}
const durLabel    = (m: number, lang: Language = 'ja') => {
  if(m<=0) return '';
  if(lang==='en') return m>=60?`${Math.floor(m/60)}h${m%60?` ${m%60}m`:''}`:`${m}m`;
  if(lang==='ko') return m>=60?`${Math.floor(m/60)}시간${m%60?` ${m%60}분`:''}`:`${m}분`;
  if(lang==='zh-TW') return m>=60?`${Math.floor(m/60)}小時${m%60?`${m%60}分鐘`:''}`:`${m}分鐘`;
  if(lang==='es') return m>=60?`${Math.floor(m/60)} h${m%60?` ${m%60} min`:''}`:`${m} min`;
  if(lang==='pt') return m>=60?`${Math.floor(m/60)} h${m%60?` ${m%60} min`:''}`:`${m} min`;
  if(lang==='vi') return m>=60?`${Math.floor(m/60)} giờ${m%60?` ${m%60} phút`:''}`:`${m} phút`;
  if(lang==='th') return m>=60?`${Math.floor(m/60)} ชม.${m%60?` ${m%60} น.`:''}`:`${m} น.`;
  if(lang==='id') return m>=60?`${Math.floor(m/60)} jam${m%60?` ${m%60} mnt`:''}`:`${m} mnt`;
  return m>=60?`${Math.floor(m/60)}時間${m%60?`${m%60}分`:''}` :`${m}分`;
};
const getDateInfo = (s: string) => { const d=new Date(s+'T12:00:00'); return {day:d.getDate(),month:d.getMonth()+1,year:d.getFullYear()}; };
const getWeekDates= (s:string, weekStartsOn:0|1=0)=>{ const d=new Date(s+'T12:00:00'),offset=monthFirstOffset(d.getDay(),weekStartsOn); return Array.from({length:7},(_,i)=>{const c=new Date(d);c.setDate(d.getDate()-offset+i);return dateToStr(c);}); };
const shiftMonth  = (y:number,m:number,d:number)=>{ let nm=m+d,ny=y; if(nm<0){nm=11;ny--;}if(nm>11){nm=0;ny++;} return {year:ny,month:nm}; };

const summarizeCustomRec=(r:CustomRec):string=>{
  const WD=['日','月','火','水','木','金','土'];
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'毎時':`${r.interval}時間ごと`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'毎日':`${r.interval}日ごと`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'毎週':`${r.interval}週間ごと`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join('・');
    main=days?`${base}の${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'毎月':`${r.interval}ヶ月ごと`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'最終':`第${r.weekNumber}`;
      main=`${base}${wn}${WD[r.weekday??1]}曜日`;
    } else {
      const d=r.dayOfMonth==='last'?'月末':`${r.dayOfMonth??1}日`;
      main=`${base}${d}`;
    }
  } else {
    const base=r.interval===1?'毎年':`${r.interval}年ごと`;
    const d=r.yearDay===0?'末':`${r.yearDay??1}日`;
    main=`${base}${r.yearMonth??1}月${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=`・${r.endCount}回で終了`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=`・〜${dt.getMonth()+1}月${dt.getDate()}日`;
  }
  return main;
};

const summarizeCustomRecEn=(r:CustomRec):string=>{
  const ordinal=(n:number)=>{
    if(n%10===1&&n%100!==11) return `${n}st`;
    if(n%10===2&&n%100!==12) return `${n}nd`;
    if(n%10===3&&n%100!==13) return `${n}rd`;
    return `${n}th`;
  };
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'Every hour':`Every ${r.interval} hours`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'Every day':`Every ${r.interval} days`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'Every week':`Every ${r.interval} weeks`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>DAY_NAMES_EN[d]).join(', ');
    main=days?`${base} on ${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'Every month':`Every ${r.interval} months`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'last':ordinal(r.weekNumber??1);
      main=`${base} on the ${wn} ${DAY_NAMES_EN[r.weekday??1]}`;
    } else {
      const d=r.dayOfMonth==='last'?'the last day':`the ${ordinal(r.dayOfMonth??1)}`;
      main=`${base} on ${d}`;
    }
  } else {
    const base=r.interval===1?'Every year':`Every ${r.interval} years`;
    const d=r.yearDay===0?'the last day':`the ${ordinal(r.yearDay??1)}`;
    main=`${base} on ${MONTH_NAMES_EN[(r.yearMonth??1)-1]} ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · Ends after ${r.endCount} times`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · Until ${MONTH_NAMES_EN[dt.getMonth()].slice(0,3)} ${dt.getDate()}`;
  }
  return main;
};

const summarizeCustomRecKo=(r:CustomRec):string=>{
  const WD=DAY_NAMES_KO;
  const ordinal=(n:number)=>({1:'첫째',2:'둘째',3:'셋째',4:'넷째',5:'다섯째'} as Record<number,string>)[n]??`${n}번째`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'매시간':`${r.interval}시간마다`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'매일':`${r.interval}일마다`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'매주':`${r.interval}주마다`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base} ${days}요일`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'매월':`${r.interval}개월마다`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'마지막':ordinal(r.weekNumber??1);
      main=`${base} ${wn} ${WD[r.weekday??1]}요일`;
    } else {
      const d=r.dayOfMonth==='last'?'말일':`${r.dayOfMonth??1}일`;
      main=`${base} ${d}`;
    }
  } else {
    const base=r.interval===1?'매년':`${r.interval}년마다`;
    const d=r.yearDay===0?'말일':`${r.yearDay??1}일`;
    main=`${base} ${r.yearMonth??1}월 ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · ${r.endCount}회로 종료`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · ${dt.getMonth()+1}월 ${dt.getDate()}일까지`;
  }
  return main;
};

const summarizeCustomRecZhTw=(r:CustomRec):string=>{
  const WD=DAY_NAMES_ZH_TW;
  const ordinal=(n:number)=>({1:'第一',2:'第二',3:'第三',4:'第四',5:'第五'} as Record<number,string>)[n]??`第${n}`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'每小時':`每${r.interval}小時`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'每天':`每${r.interval}天`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'每週':`每${r.interval}週`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join('、');
    main=days?`${base}週${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'每月':`每${r.interval}個月`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'最後一個':ordinal(r.weekNumber??1);
      main=`${base}${wn}週${WD[r.weekday??1]}`;
    } else {
      const d=r.dayOfMonth==='last'?'月底':`${r.dayOfMonth??1}日`;
      main=`${base}${d}`;
    }
  } else {
    const base=r.interval===1?'每年':`每${r.interval}年`;
    const d=r.yearDay===0?'月底':`${r.yearDay??1}日`;
    main=`${base}${r.yearMonth??1}月${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=`・${r.endCount}次後結束`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=`・至${dt.getMonth()+1}月${dt.getDate()}日`;
  }
  return main;
};

const summarizeCustomRecEs=(r:CustomRec):string=>{
  const WD=DAY_NAMES_ES;
  const ordinal=(n:number)=>({1:'1.º',2:'2.º',3:'3.º',4:'4.º',5:'5.º'} as Record<number,string>)[n]??`${n}.º`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'Cada hora':`Cada ${r.interval} horas`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'Cada día':`Cada ${r.interval} días`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'Cada semana':`Cada ${r.interval} semanas`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base} los ${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'Cada mes':`Cada ${r.interval} meses`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'último':ordinal(r.weekNumber??1);
      main=`${base}, el ${wn} ${WD[r.weekday??1]}`;
    } else {
      const d=r.dayOfMonth==='last'?'el último día':`el día ${r.dayOfMonth??1}`;
      main=`${base}, ${d}`;
    }
  } else {
    const base=r.interval===1?'Cada año':`Cada ${r.interval} años`;
    const d=r.yearDay===0?'el último día':`el día ${r.yearDay??1}`;
    main=`${base}, ${MONTH_NAMES_ES[(r.yearMonth??1)-1]}, ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · Termina después de ${r.endCount} veces`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · Hasta el ${dt.getDate()} de ${MONTH_NAMES_ES[dt.getMonth()]}`;
  }
  return main;
};

const summarizeCustomRecPt=(r:CustomRec):string=>{
  const WD=DAY_NAMES_PT;
  const ordinal=(n:number)=>({1:'1º',2:'2º',3:'3º',4:'4º',5:'5º'} as Record<number,string>)[n]??`${n}º`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'A cada hora':`A cada ${r.interval} horas`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'Todo dia':`A cada ${r.interval} dias`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'Toda semana':`A cada ${r.interval} semanas`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base}, ${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'Todo mês':`A cada ${r.interval} meses`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'última':ordinal(r.weekNumber??1);
      main=`${base}, ${wn} ${WD[r.weekday??1]}`;
    } else {
      const d=r.dayOfMonth==='last'?'no último dia':`no dia ${r.dayOfMonth??1}`;
      main=`${base}, ${d}`;
    }
  } else {
    const base=r.interval===1?'Todo ano':`A cada ${r.interval} anos`;
    const d=r.yearDay===0?'no último dia':`no dia ${r.yearDay??1}`;
    main=`${base}, ${MONTH_NAMES_PT[(r.yearMonth??1)-1]}, ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · Termina após ${r.endCount} vezes`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · Até ${dt.getDate()} de ${MONTH_NAMES_PT[dt.getMonth()]}`;
  }
  return main;
};

const summarizeCustomRecVi=(r:CustomRec):string=>{
  const WD=DAY_NAMES_VI;
  const ordinal=(n:number)=>({1:'thứ 1',2:'thứ 2',3:'thứ 3',4:'thứ 4',5:'thứ 5'} as Record<number,string>)[n]??`thứ ${n}`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'Mỗi giờ':`Mỗi ${r.interval} giờ`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'Mỗi ngày':`Mỗi ${r.interval} ngày`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'Mỗi tuần':`Mỗi ${r.interval} tuần`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base}, ${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'Mỗi tháng':`Mỗi ${r.interval} tháng`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'tuần cuối':ordinal(r.weekNumber??1)+' của tháng';
      main=`${base}, ${WD[r.weekday??1]} ${wn}`;
    } else {
      const d=r.dayOfMonth==='last'?'ngày cuối tháng':`ngày ${r.dayOfMonth??1}`;
      main=`${base}, ${d}`;
    }
  } else {
    const base=r.interval===1?'Mỗi năm':`Mỗi ${r.interval} năm`;
    const d=r.yearDay===0?'ngày cuối':`ngày ${r.yearDay??1}`;
    main=`${base}, tháng ${r.yearMonth??1}, ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · Kết thúc sau ${r.endCount} lần`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · Đến ngày ${dt.getDate()} tháng ${dt.getMonth()+1}`;
  }
  return main;
};

const summarizeCustomRecTh=(r:CustomRec):string=>{
  const WD=DAY_NAMES_TH;
  const ordinal=(n:number)=>({1:'ที่ 1',2:'ที่ 2',3:'ที่ 3',4:'ที่ 4',5:'ที่ 5'} as Record<number,string>)[n]??`ที่ ${n}`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'ทุกชั่วโมง':`ทุก ${r.interval} ชั่วโมง`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'ทุกวัน':`ทุก ${r.interval} วัน`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'ทุกสัปดาห์':`ทุก ${r.interval} สัปดาห์`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base}, วัน${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'ทุกเดือน':`ทุก ${r.interval} เดือน`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'สุดท้าย':ordinal(r.weekNumber??1);
      main=`${base}, วัน${WD[r.weekday??1]} สัปดาห์${wn}`;
    } else {
      const d=r.dayOfMonth==='last'?'วันสุดท้ายของเดือน':`วันที่ ${r.dayOfMonth??1}`;
      main=`${base}, ${d}`;
    }
  } else {
    const base=r.interval===1?'ทุกปี':`ทุก ${r.interval} ปี`;
    const d=r.yearDay===0?'วันสุดท้าย':`วันที่ ${r.yearDay??1}`;
    main=`${base}, ${MONTH_NAMES_TH[(r.yearMonth??1)-1]}, ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · สิ้นสุดหลังจาก ${r.endCount} ครั้ง`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · ถึงวันที่ ${dt.getDate()} ${MONTH_NAMES_TH[dt.getMonth()]}`;
  }
  return main;
};

const summarizeCustomRecId=(r:CustomRec):string=>{
  const WD=DAY_NAMES_ID;
  const ordinal=(n:number)=>({1:'ke-1',2:'ke-2',3:'ke-3',4:'ke-4',5:'ke-5'} as Record<number,string>)[n]??`ke-${n}`;
  let main='';
  if(r.frequency==='hour'){
    main=r.interval===1?'Setiap jam':`Setiap ${r.interval} jam`;
  } else if(r.frequency==='day'){
    main=r.interval===1?'Setiap hari':`Setiap ${r.interval} hari`;
  } else if(r.frequency==='week'){
    const base=r.interval===1?'Setiap minggu':`Setiap ${r.interval} minggu`;
    const days=(r.weekdays??[]).sort((a,b)=>a-b).map(d=>WD[d]).join(', ');
    main=days?`${base}, hari ${days}`:base;
  } else if(r.frequency==='month'){
    const base=r.interval===1?'Setiap bulan':`Setiap ${r.interval} bulan`;
    if(r.monthlyType==='weekday'){
      const wn=r.weekNumber==='last'?'terakhir':ordinal(r.weekNumber??1);
      main=`${base}, hari ${WD[r.weekday??1]} minggu ${wn}`;
    } else {
      const d=r.dayOfMonth==='last'?'hari terakhir bulan':`tanggal ${r.dayOfMonth??1}`;
      main=`${base}, ${d}`;
    }
  } else {
    const base=r.interval===1?'Setiap tahun':`Setiap ${r.interval} tahun`;
    const d=r.yearDay===0?'hari terakhir':`tanggal ${r.yearDay??1}`;
    main=`${base}, ${MONTH_NAMES_ID[(r.yearMonth??1)-1]}, ${d}`;
  }
  if(r.endType==='count'&&r.endCount) main+=` · Berakhir setelah ${r.endCount} kali`;
  else if(r.endType==='date'&&r.endDate){
    const dt=new Date(r.endDate+'T12:00:00');
    main+=` · Sampai tanggal ${dt.getDate()} ${MONTH_NAMES_ID[dt.getMonth()]}`;
  }
  return main;
};

const recLabel=(t:Task,lang:Language='ja'):string=>{
  if(lang==='id'){
    if(t.recurrence==='daily') return 'Harian';
    if(t.recurrence==='weekly') return 'Mingguan';
    if(t.recurrence==='monthly') return 'Bulanan';
    if(t.recurrence==='yearly') return 'Tahunan';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecId(t.customRec);
    return '';
  }
  if(lang==='th'){
    if(t.recurrence==='daily') return 'รายวัน';
    if(t.recurrence==='weekly') return 'รายสัปดาห์';
    if(t.recurrence==='monthly') return 'รายเดือน';
    if(t.recurrence==='yearly') return 'รายปี';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecTh(t.customRec);
    return '';
  }
  if(lang==='vi'){
    if(t.recurrence==='daily') return 'Hằng ngày';
    if(t.recurrence==='weekly') return 'Hằng tuần';
    if(t.recurrence==='monthly') return 'Hằng tháng';
    if(t.recurrence==='yearly') return 'Hằng năm';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecVi(t.customRec);
    return '';
  }
  if(lang==='pt'){
    if(t.recurrence==='daily') return 'Diária';
    if(t.recurrence==='weekly') return 'Semanal';
    if(t.recurrence==='monthly') return 'Mensal';
    if(t.recurrence==='yearly') return 'Anual';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecPt(t.customRec);
    return '';
  }
  if(lang==='es'){
    if(t.recurrence==='daily') return 'Diaria';
    if(t.recurrence==='weekly') return 'Semanal';
    if(t.recurrence==='monthly') return 'Mensual';
    if(t.recurrence==='yearly') return 'Anual';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecEs(t.customRec);
    return '';
  }
  if(lang==='en'){
    if(t.recurrence==='daily') return 'Daily';
    if(t.recurrence==='weekly') return 'Weekly';
    if(t.recurrence==='monthly') return 'Monthly';
    if(t.recurrence==='yearly') return 'Yearly';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecEn(t.customRec);
    return '';
  }
  if(lang==='ko'){
    if(t.recurrence==='daily') return '매일';
    if(t.recurrence==='weekly') return '매주';
    if(t.recurrence==='monthly') return '매월';
    if(t.recurrence==='yearly') return '매년';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecKo(t.customRec);
    return '';
  }
  if(lang==='zh-TW'){
    if(t.recurrence==='daily') return '每天';
    if(t.recurrence==='weekly') return '每週';
    if(t.recurrence==='monthly') return '每月';
    if(t.recurrence==='yearly') return '每年';
    if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRecZhTw(t.customRec);
    return '';
  }
  if(t.recurrence==='daily') return '毎日';
  if(t.recurrence==='weekly') return '毎週';
  if(t.recurrence==='monthly') return '毎月';
  if(t.recurrence==='yearly') return '毎年';
  if(t.recurrence==='custom'&&t.customRec) return summarizeCustomRec(t.customRec);
  return '';
};

const generateCustomDates=(base:string,r:CustomRec,extendTo?:number):string[]=>{
  // extendToは繰り返しタスクの自動延長（extendRecurringSeriesIfNeeded）専用のオプション引数。
  // 省略時（通常のタスク作成時）は従来通り52件が上限
  const dates:string[]=[],maxN=r.endType==='count'?(r.endCount??20):(extendTo??52);
  const endD=r.endType==='date'?r.endDate??'':'';
  const push=(d:string)=>{ if(d>=base&&dates.length<maxN&&(!endD||d<=endD)) dates.push(d); };
  if(r.frequency==='day'){
    for(let i=0;dates.length<maxN;i++){
      const d=shiftDate(base,i*r.interval);
      if(endD&&d>endD) break;
      push(d);
    }
  } else if(r.frequency==='week'){
    const wds=(r.weekdays?.length?[...r.weekdays]:[new Date(base+'T12:00:00').getDay()]).sort((a,b)=>a-b);
    const bd=new Date(base+'T12:00:00');
    const ws=new Date(bd);ws.setDate(bd.getDate()-bd.getDay());
    for(let w=0;dates.length<maxN&&w<200;w++){
      const wsD=new Date(ws);wsD.setDate(ws.getDate()+w*r.interval*7);
      if(endD&&dateToStr(wsD)>endD) break;
      for(const wd of wds){ const day=new Date(wsD);day.setDate(wsD.getDate()+wd);push(dateToStr(day)); }
    }
  } else if(r.frequency==='month'){
    for(let m=0;dates.length<maxN&&m<300;m++){
      const md=shiftMonthBy(base,m*r.interval);
      const mD=new Date(md+'T12:00:00');
      const yr=mD.getFullYear(),mo=mD.getMonth();
      let cand:string|null=null;
      if(r.monthlyType==='weekday'){
        const wd=r.weekday??0,wn=r.weekNumber??1;
        if(wn==='last'){
          const ld=new Date(yr,mo+1,0);const diff=(ld.getDay()-wd+7)%7;ld.setDate(ld.getDate()-diff);
          if(ld.getMonth()===mo) cand=dateToStr(ld);
        } else {
          const fd=new Date(yr,mo,1);const diff=(wd-fd.getDay()+7)%7;
          const nth=fd.getDate()+diff+((wn as number)-1)*7;
          const t=new Date(yr,mo,nth);if(t.getMonth()===mo) cand=dateToStr(t);
        }
      } else {
        const dom=r.dayOfMonth??new Date(base+'T12:00:00').getDate();
        if(dom==='last'){ cand=dateToStr(new Date(yr,mo+1,0)); }
        else { const t=new Date(yr,mo,dom as number);cand=dateToStr(t.getMonth()!==mo?new Date(yr,mo+1,0):t); }
      }
      if(cand){ if(endD&&cand>endD) break; push(cand); }
    }
  } else {
    const ym=(r.yearMonth??new Date(base+'T12:00:00').getMonth()+1)-1;
    const yd=r.yearDay===0?new Date(new Date(base+'T12:00:00').getFullYear(),ym+1,0).getDate():r.yearDay??new Date(base+'T12:00:00').getDate();
    for(let y=0;dates.length<maxN;y++){
      const bd=shiftYearBy(base,y*r.interval);
      const t=new Date(new Date(bd+'T12:00:00').getFullYear(),ym,yd);
      const cand=dateToStr(t);
      if(endD&&cand>endD) break;
      push(cand);
    }
  }
  return dates;
};

// 繰り返しタスクは作成時に固定件数（毎日14日/毎週8週/毎月12ヶ月/毎年5年/カスタム終了未指定は
// 最大52件）だけ先の日付をまとめて生成し、その後自動延長されない設計だった。長期間アプリを
// 開かないと生成済みの未来インスタンスが尽き、ある日を境に繰り返しタスクが一切表示されなく
// なる不具合（実際のユーザー報告で発覚）があったため、アプリ起動時・フォアグラウンド復帰時に
// 残り日数が少なくなったシリーズへ次のバッチを追加する。
// 終了日・終了回数が明示されているシリーズ（customRec.endType!=='never'）は対象外（ユーザーが
// 意図的に設定した終了を尊重する）。カスタム時間間隔（frequency:'hour'）は、時刻を跨いだ
// 継続計算が複雑なためスコープ外（現時点では未対応）
const RECURRING_EXTEND_THRESHOLD_DAYS = 30;
function extendRecurringSeriesIfNeeded(tasks: Task[]): Task[] {
  const groups = new Map<string,Task[]>();
  for(const t of tasks){
    if(!t.recurrence) continue;
    // seriesIdが無いレガシーデータはsameRecurringSeriesと同じ代替キー（名前+繰り返し設定+開始時刻）でグループ化する
    const key = t.seriesId ?? `legacy:${t.name}|${t.recurrence}|${t.startTime}`;
    const arr = groups.get(key); if(arr) arr.push(t); else groups.set(key,[t]);
  }
  const threshold = shiftDate(todayStr(), RECURRING_EXTEND_THRESHOLD_DAYS);
  const additions: Task[] = [];
  for(const series of groups.values()){
    const first = series[0];
    if(first.recurrence==='custom'){
      if(!first.customRec || first.customRec.endType!=='never' || first.customRec.frequency==='hour') continue;
    }
    const dates = series.map(t=>t.date).sort();
    const minDate = dates[0], maxDate = dates[dates.length-1];
    if(maxDate >= threshold) continue; // まだ十分先まで生成済み
    const existingDates = new Set(dates);
    let newDates: string[] = [];
    if(first.recurrence==='custom' && first.customRec){
      // generateCustomDatesを長めのextendToで呼び直し、maxDateより後かつ未生成の分だけ採用する。
      // 長期間アプリを開いていなかった場合でも閾値を超えるまで確実に埋まるよう、
      // 1回のバッチで足りなければextendToを伸ばしながらリトライする
      for(let extendTo=100; extendTo<=5000; extendTo+=100){
        const all = generateCustomDates(minDate, first.customRec, extendTo);
        newDates = all.filter(d=>d>maxDate && !existingDates.has(d));
        const lastAll = all[all.length-1];
        if((lastAll && lastAll>=threshold) || all.length<extendTo) break;
      }
    } else if(first.recurrence){
      const step =
        first.recurrence==='daily'  ? (i:number)=>shiftDate(minDate,i) :
        first.recurrence==='weekly' ? (i:number)=>shiftDate(minDate,i*7) :
        first.recurrence==='monthly'? (i:number)=>shiftMonthBy(minDate,i) :
        first.recurrence==='yearly' ? (i:number)=>shiftYearBy(minDate,i) : null;
      // 固定バッチ件数ではなく、しきい値（今日+30日）を超える日付が出るまで生成し続ける。
      // 長期間アプリを開いていなかった場合、1バッチぶんの追加だけでは今日にすら追いつかない
      // ことがあるため（実際にこの固定バッチ方式で検証中に発覚した不具合）
      if(step){
        for(let i=0;i<5000;i++){
          const d=step(i);
          if(d>maxDate && !existingDates.has(d)){
            newDates.push(d);
            if(d>=threshold) break;
          }
        }
      }
    }
    if(newDates.length===0) continue;
    const template = series.find(t=>t.date===maxDate) ?? first;
    for(const d of newDates){
      additions.push({...template,id:uid(),date:d,completed:false,completedAt:undefined,postponedCount:0,lastPostponedDate:undefined});
    }
  }
  return additions.length>0 ? [...tasks,...additions] : tasks;
}

// ── Free slots ────────────────────────────────────────────────────────────────

function calcFreeSlots(tasks: Task[], date: string, s: Settings): FreeSlot[] {
  const wMin=toMin(s.wakeTime);
  // Adjust times that fall before wakeTime to be treated as next-day (midnight-crossing)
  const adjM=(t:string)=>{const m=toMin(t);return m<wMin?m+1440:m;};
  const taskSlots = tasks
    .filter(t=>t.date===date&&!t.isLater&&t.startTime)
    .map(t=>{const st=adjM(t.startTime!);return [st,st+(t.duration??0)] as [number,number];});
  const raw = [...taskSlots].sort((a,b)=>a[0]-b[0]);
  const scheduled:[number,number][]=[];
  for(const s of raw){
    if(scheduled.length===0||s[0]>scheduled[scheduled.length-1][1]) scheduled.push([...s]);
    else scheduled[scheduled.length-1][1]=Math.max(scheduled[scheduled.length-1][1],s[1]);
  }
  const slots:FreeSlot[]=[];
  let cur=wMin;
  const end=adjM(s.sleepTime);
  for(const [st,en] of scheduled){
    if(cur>=end) break;
    if(st>cur){
      const slotEnd=Math.min(st,end);
      slots.push({start:fromMin(cur),end:fromMin(slotEnd),min:slotEnd-cur});
    }
    cur=Math.max(cur,en);
  }
  if(cur<end) slots.push({start:fromMin(cur),end:fromMin(end),min:end-cur});
  return slots;
}

// ── MonthCalendar ─────────────────────────────────────────────────────────────

function MonthCalendar({selected,onSelect,onClose,tasks}:{selected:string;onSelect:(d:string)=>void;onClose:()=>void;tasks:Task[];}) {
  const {tr,language} = useI18n();
  const init = new Date(selected+'T12:00:00');
  const [vm,setVm] = useState({year:init.getFullYear(),month:init.getMonth()});
  const today = todayStr();

  const tasksByDate = useMemo(()=>{
    const map = new Map<string,Task[]>();
    tasks.filter(t=>!t.isLater&&t.startTime).forEach(t=>{
      if(!map.has(t.date)) map.set(t.date,[]);
      map.get(t.date)!.push(t);
    });
    return map;
  },[tasks]);

  const days = useMemo(()=>{
    const {year,month}=vm;
    const first=new Date(year,month,1).getDay();
    const total=new Date(year,month+1,0).getDate();
    const arr:(string|null)[]=Array(first).fill(null);
    for(let d=1;d<=total;d++) arr.push(dateToStr(new Date(year,month,d)));
    return arr;
  },[vm]);

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center px-3" onClick={onClose}>
      <div className="bg-white w-full max-w-md rounded-3xl overflow-hidden shadow-2xl" onClick={e=>e.stopPropagation()}>
        {/* Header */}
        <div className="px-4 pt-4 pb-2">
          <div className="flex items-center justify-between mb-3">
            <button onClick={()=>setVm(m=>shiftMonth(m.year,m.month,-1))} className="w-9 h-9 flex items-center justify-center text-gray-600"><AppIcons.caretLeft/></button>
            <span className="font-bold text-gray-900 text-base">{language==='ja'?`${vm.year}年${vm.month+1}月`:language==='ko'?`${vm.year}년 ${vm.month+1}월`:language==='zh-TW'?`${vm.year}年${vm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[vm.month]} de ${vm.year}`:language==='pt'?`${MONTH_NAMES_PT[vm.month]} de ${vm.year}`:language==='vi'?`Tháng ${vm.month+1}, ${vm.year}`:language==='th'?`${MONTH_NAMES_TH[vm.month]} ${vm.year}`:language==='id'?`${MONTH_NAMES_ID[vm.month]} ${vm.year}`:`${MONTH_NAMES_EN[vm.month]} ${vm.year}`}</span>
            <button onClick={()=>setVm(m=>shiftMonth(m.year,m.month,1))} className="w-9 h-9 flex items-center justify-center text-gray-600"><AppIcons.caretRight/></button>
          </div>
          <div className="grid grid-cols-7 mb-1">
            {DAY_NAMES.map((n,i)=>(
              <div key={i} className={`text-center text-xs font-semibold py-1 text-gray-400`}>{dayNameFor(language,i)}</div>
            ))}
          </div>
        </div>
        {/* Grid */}
        <div className="px-2 pb-2 max-h-[70vh] overflow-y-auto">
          <div className="grid grid-cols-7 gap-y-1">
            {days.map((d,i)=>{
              const dayTasks = d ? (tasksByDate.get(d)??[]).slice(0,2) : [];
              const isSel=d===selected, isToday=d===today;
              return (
                <button key={i} disabled={!d}
                  onClick={()=>{if(d){onSelect(d);onClose();}}}
                  className="flex flex-col items-center px-0.5 py-0.5 rounded-xl active:bg-gray-50">
                  <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                    !d?'':isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-100 font-bold text-gray-900':'text-gray-600'
                  }`}>
                    {d?new Date(d+'T12:00:00').getDate():''}
                  </span>
                  <div className="w-full space-y-0.5 mt-0.5 min-h-[20px]">
                    {dayTasks.map((t,ti)=>(
                      <div key={ti} className="w-full bg-gray-100 rounded px-1 overflow-hidden">
                        <p className="text-[9px] text-gray-600 truncate leading-tight py-px">{t.name}</p>
                      </div>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        {/* Footer */}
        <div className="border-t border-gray-100 px-4 py-3 flex justify-end">
          <button onClick={onClose} className="text-sm text-gray-500 font-semibold px-4 py-1.5">{tr('closeButton')}</button>
        </div>
      </div>
    </div>
  );
}

// ── CalendarPage ─────────────────────────────────────────────────────────────

function CalendarPage({date,tasks,customTabs,onSelect,onClose,weekStartsOn=0}:{date:string;tasks:Task[];customTabs:CustomTab[];onSelect:(d:string)=>void;onClose:()=>void;weekStartsOn?:0|1;}) {
  const {tr,language} = useI18n();
  const [vm,setVm]=useState(()=>{const d=new Date(date+'T12:00:00');return {year:d.getFullYear(),month:d.getMonth()};});
  const [catFilter,setCatF]=useState<string|null>(null);
  const today=todayStr();

  const filtered=useMemo(()=>catFilter?tasks.filter(t=>t.category===catFilter):tasks,[tasks,catFilter]);
  const tasksByDate=useMemo(()=>{
    const map=new Map<string,Task[]>();
    filtered.filter(t=>!t.isLater&&t.startTime).forEach(t=>{
      if(!map.has(t.date)) map.set(t.date,[]);
      map.get(t.date)!.push(t);
    });
    return map;
  },[filtered]);

  const days=useMemo(()=>{
    const {year,month}=vm;
    const first=monthFirstOffset(new Date(year,month,1).getDay(),weekStartsOn);
    const total=new Date(year,month+1,0).getDate();
    const arr:(string|null)[]=Array(first).fill(null);
    for(let d=1;d<=total;d++) arr.push(dateToStr(new Date(year,month,d)));
    return arr;
  },[vm,weekStartsOn]);

  return (
    <div className="fixed inset-0 z-[80] bg-white flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between px-4 pb-3 border-b border-gray-100 bg-white" style={{paddingTop:'calc(1rem + env(safe-area-inset-top))'}}>
        <button onClick={onClose} className="w-9 h-9 flex items-center justify-center text-gray-600"><AppIcons.caretLeft/></button>
        <div className="flex items-center gap-3">
          <button onClick={()=>setVm(m=>shiftMonth(m.year,m.month,-1))}
            className="w-9 h-9 flex items-center justify-center text-gray-500 bg-gray-100 rounded-xl"><AppIcons.caretLeft/></button>
          <span className="font-bold text-gray-900 text-base min-w-[7rem] text-center">{language==='ja'?`${vm.year}年${vm.month+1}月`:language==='ko'?`${vm.year}년 ${vm.month+1}월`:language==='zh-TW'?`${vm.year}年${vm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[vm.month]} de ${vm.year}`:language==='pt'?`${MONTH_NAMES_PT[vm.month]} de ${vm.year}`:language==='vi'?`Tháng ${vm.month+1}, ${vm.year}`:language==='th'?`${MONTH_NAMES_TH[vm.month]} ${vm.year}`:language==='id'?`${MONTH_NAMES_ID[vm.month]} ${vm.year}`:`${MONTH_NAMES_EN[vm.month]} ${vm.year}`}</span>
          <button onClick={()=>setVm(m=>shiftMonth(m.year,m.month,1))}
            className="w-9 h-9 flex items-center justify-center text-gray-500 bg-gray-100 rounded-xl"><AppIcons.caretRight/></button>
        </div>
        <button onClick={()=>{const d=new Date();setVm({year:d.getFullYear(),month:d.getMonth()});onSelect(today);}}
          className="text-xs font-bold px-3 py-1.5 bg-[var(--c-primary)] text-white rounded-full">{tr('todayButton')}</button>
      </div>

      {/* Category filter - file tabs */}
      <div className="bg-[var(--c-primary)]">
        <div className="flex items-end px-3 pt-2" style={{overflowX:'auto',WebkitOverflowScrolling:'touch'}}>
          {([{key:null as string|null,label:tr('fileTabAll')},...customTabs.map(t=>({key:t.id,label:t.name}))]).map(({key,label})=>{
            const active=catFilter===key;
            return (
              <button key={String(key)} onClick={()=>setCatF(key)}
                className="shrink-0 relative"
                style={active?{
                  width:'80px',padding:'7px 12px 9px',background:'white',color:'#1F1F1F',fontWeight:700,fontSize:'0.875rem',
                  border:'none',borderRadius:'14px 14px 0 0',marginBottom:'-2px',zIndex:10,
                  overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                }:{
                  width:'80px',padding:'5px 12px',background:'rgba(0,0,0,0.12)',color:'rgba(255,255,255,0.88)',fontWeight:600,fontSize:'0.875rem',
                  border:'none',borderRadius:'14px 14px 0 0',marginBottom:'2px',
                  overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                }}>{label}</button>
            );
          })}
        </div>
      </div>

      {/* Day headers */}
      <div className="grid grid-cols-7 px-2 pt-3 pb-1">
        {weekDayOrder(weekStartsOn).map(dow=>(
          <div key={dow} className={`text-center text-xs font-semibold text-gray-400`}>{dayNameFor(language,dow)}</div>
        ))}
      </div>

      {/* Calendar grid */}
      <div className="flex-1 overflow-y-auto px-2 pb-8">
        <div className="grid grid-cols-7" style={{height:'100%',gridAutoRows:'1fr'}}>
          {days.map((d,i)=>{
            const dayTasks=d?(tasksByDate.get(d)??[]):[];
            const isSel=d===date,isToday=d===today;
            return (
              <button key={i} disabled={!d} onClick={()=>{if(d){onSelect(d);}}}
                className="flex flex-col items-start py-1 px-0.5 rounded-2xl active:bg-gray-50" style={{minHeight:'100px'}}>
                <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold mx-auto ${
                  !d?'':isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-100 text-gray-900':'text-gray-700'
                }`}>
                  {d?new Date(d+'T12:00:00').getDate():''}
                </span>
                <div className="w-full space-y-px mt-0.5">
                  {dayTasks.slice(0,3).map((t,ti)=>(
                    <div key={ti} className={`w-full rounded px-1 overflow-hidden ${isSel?'bg-gray-700':'bg-gray-100'}`}>
                      <p className={`text-[8px] truncate leading-tight py-px ${isSel?'text-white':'text-gray-600'}`}>{t.name}</p>
                    </div>
                  ))}
                  {dayTasks.length>3&&(
                    <p className={`text-[8px] text-center leading-tight ${isSel?'text-gray-300':'text-gray-400'}`}>+{dayTasks.length-3}</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── SearchPage ────────────────────────────────────────────────────────────────

function SearchPage({tasks,onClose,onSelect}:{tasks:Task[];onClose:()=>void;onSelect:(t:Task)=>void;}) {
  const {tr,language} = useI18n();
  const [query,setQuery]=useState('');
  const inputRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{inputRef.current?.focus();},[]);

  const results=useMemo(()=>{
    const q=query.trim().toLowerCase();
    if(!q) return [];
    return tasks.filter(t=>
      t.name.toLowerCase().includes(q)||
      (t.memo??'').toLowerCase().includes(q)||
      (t.tags??[]).some(tag=>tag.toLowerCase().includes(q))
    ).sort((a,b)=>b.date.localeCompare(a.date)||(a.startTime??'').localeCompare(b.startTime??''));
  },[tasks,query]);

  const fmtDate=(d:string)=>{
    const dt=new Date(d+'T12:00:00');
    if(language==='en') return `${MONTH_NAMES_EN[dt.getMonth()].slice(0,3)} ${dt.getDate()} (${DAY_NAMES_EN[dt.getDay()]})`;
    if(language==='ko') return `${dt.getMonth()+1}월 ${dt.getDate()}일 (${DAY_NAMES_KO[dt.getDay()]})`;
    if(language==='zh-TW') return `${dt.getMonth()+1}月${dt.getDate()}日（週${DAY_NAMES_ZH_TW[dt.getDay()]}）`;
    if(language==='es') return `${dt.getDate()} de ${MONTH_NAMES_ES[dt.getMonth()]} (${DAY_NAMES_ES[dt.getDay()]})`;
    if(language==='pt') return `${dt.getDate()} de ${MONTH_NAMES_PT[dt.getMonth()]} (${DAY_NAMES_PT[dt.getDay()]})`;
    if(language==='vi') return `${dt.getDate()} tháng ${dt.getMonth()+1} (${DAY_NAMES_VI[dt.getDay()]})`;
    if(language==='th') return `${dt.getDate()} ${MONTH_NAMES_TH[dt.getMonth()]} (${DAY_NAMES_TH[dt.getDay()]})`;
    if(language==='id') return `${dt.getDate()} ${MONTH_NAMES_ID[dt.getMonth()]} (${DAY_NAMES_ID[dt.getDay()]})`;
    return `${dt.getMonth()+1}月${dt.getDate()}日（${DAY_NAMES[dt.getDay()]}）`;
  };

  return (
    <div className="fixed inset-0 z-[90] bg-white flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 pb-3 border-b border-gray-100" style={{paddingTop:'calc(1rem + env(safe-area-inset-top))'}}>
        <button onClick={onClose} className="text-sm font-semibold text-gray-600 shrink-0">{tr('cancelButton')}</button>
        <div className="flex-1 flex items-center gap-2 bg-gray-100 rounded-xl px-3 py-2.5">
          <AppIcons.search size={16} className="text-gray-400 shrink-0"/>
          <input ref={inputRef} type="text" value={query} onChange={e=>setQuery(e.target.value)}
            placeholder={tr('searchPlaceholder')}
            className="flex-1 text-sm bg-transparent outline-none text-gray-900 placeholder-gray-400"/>
          {query&&<button onClick={()=>setQuery('')} className="text-gray-400 text-lg leading-none">×</button>}
        </div>
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto">
        {!query?(
          <div className="py-20 text-center"><AppIcons.search size={40} className="mx-auto mb-2 text-gray-300"/><p className="text-sm text-gray-400">{tr('searchEmptyPrompt')}</p></div>
        ):results.length===0?(
          <div className="py-20 text-center"><AppIcons.smileySad className="mx-auto mb-2 text-gray-300"/><p className="text-sm text-gray-400">{tr('searchNoResults').replace('{q}',()=>query)}</p></div>
        ):(
          <div>
            <p className="text-xs text-gray-400 px-4 pt-3 pb-1">{language==='ja'?`${results.length}件`:language==='ko'?`${results.length}개`:language==='zh-TW'?`${results.length}項`:language==='es'?`${results.length} resultado${results.length===1?'':'s'}`:language==='pt'?`${results.length} resultado${results.length===1?'':'s'}`:language==='vi'?`${results.length} kết quả`:language==='th'?`${results.length} ผลลัพธ์`:language==='id'?`${results.length} hasil`:`${results.length} result${results.length===1?'':'s'}`}</p>
            {results.map(t=>(
              <button key={t.id} onClick={()=>onSelect(t)}
                className="w-full flex items-center gap-3 px-4 py-3.5 border-b border-gray-50 active:bg-gray-50 text-left">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-900">{t.name}</p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {t.isLater?tr('laterTabLabel'):fmtDate(t.date)}
                    {t.startTime&&` · ${t.startTime}`}
                    {t.category&&<span className="ml-1 bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded-full text-[10px]">{t.category}</span>}
                  </p>
                  {t.memo&&<p className="text-xs text-gray-300 truncate mt-0.5">{t.memo}</p>}
                </div>
                <AppIcons.caretRight className="text-gray-300"/>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── StatsPage（振り返り分析、PC版・第3段階） ─────────────────────────────────────
// 新しいチャートライブラリは導入せず、既存のTailwind幅ベースの単色バー（例: VoiceWaveform）と
// 同じ発想のCSS幅バーで実装する。単一指標（完了率）の大小を表すだけなので配色は単色
// （var(--c-primary)）固定で十分——複数系列の識別が要る場面ではないため、カテゴリ別配色は導入しない
function StatsPage({tasks,customTabs,onClose}:{tasks:Task[];customTabs:CustomTab[];onClose:()=>void;}) {
  const {tr,language} = useI18n();

  const dayLabel=(d:string)=>{
    const {month,day}=getDateInfo(d);
    const dow=new Date(d+'T12:00:00').getDay();
    return `${month}/${day}(${dayNameFor(language,dow)})`;
  };

  const {weekRate,weekCompleted,weekTotal,streak,last7,byTab} = useMemo(()=>{
    const today = todayStr();
    const days = Array.from({length:7},(_,i)=>shiftDate(today,i-6));
    const last7 = days.map(d=>{
      const dayTasks = tasks.filter(t=>t.date===d&&!t.isLater&&t.startTime);
      const completed = dayTasks.filter(t=>t.completed).length;
      return {date:d,total:dayTasks.length,completed};
    });
    const weekTotal = last7.reduce((s,d)=>s+d.total,0);
    const weekCompleted = last7.reduce((s,d)=>s+d.completed,0);
    const weekRate = weekTotal>0 ? Math.round(weekCompleted/weekTotal*100) : null;

    // 連続達成日数: 前日から遡って「その日の予定がすべて完了している」日が何日続いているか数える。
    // 当日分はまだ進行中とみなし、空/未完了でも連続記録を途切れさせない（前日以前のみ判定対象にする）
    let streak=0;
    let cursor=today;
    for(let i=0;i<365;i++){
      const dayTasks = tasks.filter(t=>t.date===cursor&&!t.isLater&&t.startTime);
      const allDone = dayTasks.length>0 && dayTasks.every(t=>t.completed);
      if(!allDone){
        if(cursor===today){ cursor=shiftDate(cursor,-1); continue; }
        break;
      }
      streak++;
      cursor=shiftDate(cursor,-1);
    }

    // ファイルタブ別は直近30日分のみ対象（振り返りとして意味のある範囲に絞る）
    const since=shiftDate(today,-29);
    const byTab = customTabs.map(tab=>{
      const tabTasks = tasks.filter(t=>t.category===tab.id&&!t.isLater&&t.startTime&&t.date>=since&&t.date<=today);
      const completed = tabTasks.filter(t=>t.completed).length;
      return {tab,total:tabTasks.length,completed,rate:tabTasks.length>0?Math.round(completed/tabTasks.length*100):null};
    }).filter(x=>x.total>0);

    return {weekRate,weekCompleted,weekTotal,streak,last7,byTab};
  },[tasks,customTabs]);

  const Bar=({label,completed,total,rate}:{label:string;completed:number;total:number;rate:number|null})=>(
    <div className="flex items-center gap-3">
      <span className="w-20 text-xs text-gray-500 shrink-0 truncate">{label}</span>
      <div className="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
        <div className="h-full bg-[var(--c-primary)] rounded-full transition-all" style={{width:`${rate??0}%`}}/>
      </div>
      <span className="w-20 text-xs text-gray-400 text-right shrink-0">{total>0?`${completed}/${total}（${rate}%）`:'—'}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[90] bg-white flex flex-col">
      <div className="flex items-center gap-3 px-4 pb-3 border-b border-gray-100" style={{paddingTop:'calc(1rem + env(safe-area-inset-top))'}}>
        <button onClick={onClose} className="text-sm font-semibold text-gray-600 shrink-0">{tr('cancelButton')}</button>
        <span className="text-base font-bold text-gray-900">{tr('statsNavLabel')}</span>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {/* 概要タイル */}
        <div className="grid grid-cols-3 gap-3 mb-6">
          <div className="bg-gray-50 rounded-2xl px-3 py-3.5">
            <p className="text-[11px] text-gray-400 mb-1">{tr('statsWeekRateLabel')}</p>
            <p className="text-xl font-bold text-gray-900">{weekRate===null?'—':`${weekRate}%`}</p>
          </div>
          <div className="bg-gray-50 rounded-2xl px-3 py-3.5">
            <p className="text-[11px] text-gray-400 mb-1">{tr('statsWeekCompletedLabel')}</p>
            <p className="text-xl font-bold text-gray-900">{weekCompleted}<span className="text-xs font-medium text-gray-400">/{weekTotal}</span></p>
          </div>
          <div className="bg-gray-50 rounded-2xl px-3 py-3.5">
            <p className="text-[11px] text-gray-400 mb-1">{tr('statsStreakLabel')}</p>
            <p className="text-xl font-bold text-gray-900">{streak}<span className="text-xs font-medium text-gray-400">{tr('statsStreakUnit')}</span></p>
          </div>
        </div>

        {/* 直近7日間 */}
        <p className="text-sm font-bold text-gray-800 mb-3">{tr('statsLast7DaysLabel')}</p>
        <div className="space-y-2.5 mb-6">
          {last7.map(d=>(
            <Bar key={d.date} label={dayLabel(d.date)} completed={d.completed} total={d.total}
              rate={d.total>0?Math.round(d.completed/d.total*100):0}/>
          ))}
        </div>

        {/* ファイルタブ別（直近30日） */}
        {byTab.length>0&&(
          <>
            <p className="text-sm font-bold text-gray-800 mb-3">{tr('statsByTabLabel')}</p>
            <div className="space-y-2.5">
              {byTab.map(x=>(
                <Bar key={x.tab.id} label={x.tab.name} completed={x.completed} total={x.total} rate={x.rate??0}/>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function autoIcon(name: string): string {
  const n = name;
  if (/食|飯|昼|夕|朝|ご飯|食事|弁当|外食|レストラン|カフェ|ランチ|ディナー/.test(n)) return '🍽️';
  if (/運動|走|ジョギング|ランニング|筋トレ|ジム|スポーツ|泳|水泳|トレーニング/.test(n)) return '🏃';
  if (/仕事|会議|ミーティング|打ち合わせ|報告|プレゼン|業務|出社|退社|資料/.test(n)) return '💼';
  if (/読書|本|勉強|学習|テスト|試験|宿題|課題|授業|講義/.test(n)) return '📚';
  if (/薬|病院|診察|通院|クリニック|歯医者/.test(n)) return '💊';
  if (/買い物|ショッピング|スーパー|購入/.test(n)) return '🛒';
  if (/掃除|洗濯|片付|家事|料理|炊事/.test(n)) return '🏠';
  if (/パソコン|PC|コード|プログラム|開発|デザイン/.test(n)) return '💻';
  if (/電話|通話|連絡|メール|LINE|チャット/.test(n)) return '📞';
  if (/音楽|歌|ピアノ|ギター|練習/.test(n)) return '🎵';
  if (/お風呂|シャワー|入浴|風呂/.test(n)) return '🛁';
  if (/犬|猫|ペット|散歩/.test(n)) return '🐕';
  if (/目標|ゴール|確認|チェック/.test(n)) return '🎯';
  if (/起床|起き|起きる/.test(n)) return '⭐';
  return '';
}

const ICON_CATEGORIES:{label:string;labelEn:string;labelEs:string;labelPt:string;labelVi:string;labelTh:string;labelId:string;labelKo:string;labelZhTw:string;icons:{key:string;label:string;labelEn:string;labelEs:string;labelPt:string;labelVi:string;labelTh:string;labelId:string;labelKo:string;labelZhTw:string;pro?:boolean}[]}[]=[
  {label:'日常',labelEn:'Daily',labelEs:'Diario',labelPt:'Diário',labelVi:'Hằng ngày',labelTh:'รายวัน',labelId:'Harian',labelKo:'일상',labelZhTw:'日常',icons:[
    {key:'task',    label:'メモ',   labelEn:'Note',labelEs:'Nota',labelPt:'Nota',labelVi:'Ghi chú',labelTh:'บันทึก',labelId:'Catatan',     labelKo:'메모',   labelZhTw:'備註'},
    {key:'shopping',label:'買い物', labelEn:'Shopping',labelEs:'Compras',labelPt:'Compras',labelVi:'Mua sắm',labelTh:'ช้อปปิ้ง',labelId:'Belanja', labelKo:'쇼핑',   labelZhTw:'購物'},
    {key:'food',    label:'食事',   labelEn:'Meal',labelEs:'Comida',labelPt:'Refeição',labelVi:'Bữa ăn',labelTh:'มื้ออาหาร',labelId:'Makan',     labelKo:'식사',   labelZhTw:'用餐'},
    {key:'cooking', label:'料理',   labelEn:'Cooking',labelEs:'Cocina',labelPt:'Cozinhar',labelVi:'Nấu ăn',labelTh:'ทำอาหาร',labelId:'Memasak',  labelKo:'요리',   labelZhTw:'烹飪'},
    {key:'clean',   label:'掃除',   labelEn:'Cleaning',labelEs:'Limpieza',labelPt:'Limpeza',labelVi:'Dọn dẹp',labelTh:'ทำความสะอาด',labelId:'Bersih-bersih', labelKo:'청소',   labelZhTw:'打掃'},
    {key:'washing', label:'洗濯',   labelEn:'Laundry',labelEs:'Lavandería',labelPt:'Lavanderia',labelVi:'Giặt ủi',labelTh:'ซักรีด',labelId:'Cucian',  labelKo:'빨래',   labelZhTw:'洗衣'},
    {key:'rest',    label:'休憩',   labelEn:'Break',labelEs:'Descanso',labelPt:'Descanso',labelVi:'Nghỉ ngơi',labelTh:'พักผ่อน',labelId:'Istirahat',    labelKo:'휴식',   labelZhTw:'休息'},
    {key:'sleep',   label:'睡眠',   labelEn:'Sleep',labelEs:'Dormir',labelPt:'Dormir',labelVi:'Ngủ',labelTh:'นอนหลับ',labelId:'Tidur',    labelKo:'수면',   labelZhTw:'睡眠'},
    {key:'home',    label:'家',     labelEn:'Home',labelEs:'Casa',labelPt:'Casa',labelVi:'Nhà',labelTh:'บ้าน',labelId:'Rumah',     labelKo:'집',     labelZhTw:'家'},
    {key:'paw',     label:'散歩',   labelEn:'Walk',labelEs:'Caminar',labelPt:'Caminhada',labelVi:'Đi bộ',labelTh:'เดินเล่น',labelId:'Jalan kaki',     labelKo:'산책',   labelZhTw:'散步'},
    {key:'health',  label:'健康',   labelEn:'Health',labelEs:'Salud',labelPt:'Saúde',labelVi:'Sức khỏe',labelTh:'สุขภาพ',labelId:'Kesehatan',   labelKo:'건강',   labelZhTw:'健康'},
    {key:'cake',    label:'お菓子', labelEn:'Snack',labelEs:'Botana',labelPt:'Lanche',labelVi:'Đồ ăn vặt',labelTh:'ขนม',labelId:'Camilan',    labelKo:'간식',   labelZhTw:'點心',  pro:true},
    {key:'pizza',   label:'ピザ',   labelEn:'Pizza',labelEs:'Pizza',labelPt:'Pizza',labelVi:'Pizza',labelTh:'พิซซ่า',labelId:'Pizza',    labelKo:'피자',   labelZhTw:'披薩',  pro:true},
    {key:'bathtub', label:'お風呂', labelEn:'Bath',labelEs:'Baño',labelPt:'Banho',labelVi:'Tắm',labelTh:'อาบน้ำ',labelId:'Mandi',     labelKo:'목욕',   labelZhTw:'泡澡',  pro:true},
    {key:'bed',     label:'ベッド', labelEn:'Bed',labelEs:'Cama',labelPt:'Cama',labelVi:'Giường',labelTh:'เตียง',labelId:'Tempat tidur',      labelKo:'침대',   labelZhTw:'床',    pro:true},
  ]},
  {label:'仕事・学習',labelEn:'Work & Study',labelEs:'Trabajo y estudio',labelPt:'Trabalho e estudo',labelVi:'Công việc và học tập',labelTh:'งานและการเรียน',labelId:'Kerja & Belajar',labelKo:'업무·학습',labelZhTw:'工作、學習',icons:[
    {key:'work',     label:'仕事',   labelEn:'Work',labelEs:'Trabajo',labelPt:'Trabalho',labelVi:'Công việc',labelTh:'งาน',labelId:'Kerja',     labelKo:'업무',   labelZhTw:'工作'},
    {key:'meeting',  label:'会議',   labelEn:'Meeting',labelEs:'Reunión',labelPt:'Reunião',labelVi:'Họp',labelTh:'ประชุม',labelId:'Rapat',  labelKo:'회의',   labelZhTw:'會議'},
    {key:'document', label:'書類',   labelEn:'Document',labelEs:'Documento',labelPt:'Documento',labelVi:'Tài liệu',labelTh:'เอกสาร',labelId:'Dokumen', labelKo:'서류',   labelZhTw:'文件'},
    {key:'mail',     label:'メール', labelEn:'Mail',labelEs:'Correo',labelPt:'E-mail',labelVi:'Email',labelTh:'อีเมล',labelId:'Surel',     labelKo:'메일',   labelZhTw:'郵件'},
    {key:'calendar', label:'予定',   labelEn:'Schedule',labelEs:'Horario',labelPt:'Agenda',labelVi:'Lịch trình',labelTh:'ตารางนัดหมาย',labelId:'Jadwal', labelKo:'일정',   labelZhTw:'行程'},
    {key:'study',    label:'勉強',   labelEn:'Study',labelEs:'Estudiar',labelPt:'Estudar',labelVi:'Học tập',labelTh:'เรียน',labelId:'Belajar',    labelKo:'공부',   labelZhTw:'讀書'},
    {key:'book',     label:'読書',   labelEn:'Reading',labelEs:'Lectura',labelPt:'Leitura',labelVi:'Đọc sách',labelTh:'อ่านหนังสือ',labelId:'Membaca',  labelKo:'독서',   labelZhTw:'閱讀'},
    {key:'phone',    label:'電話',   labelEn:'Phone',labelEs:'Teléfono',labelPt:'Telefone',labelVi:'Điện thoại',labelTh:'โทรศัพท์',labelId:'Telepon',    labelKo:'전화',   labelZhTw:'電話'},
    {key:'money',    label:'お金',   labelEn:'Money',labelEs:'Dinero',labelPt:'Dinheiro',labelVi:'Tiền',labelTh:'เงิน',labelId:'Uang',    labelKo:'돈',     labelZhTw:'金錢'},
    {key:'payment',  label:'支払い', labelEn:'Payment',labelEs:'Pago',labelPt:'Pagamento',labelVi:'Thanh toán',labelTh:'ชำระเงิน',labelId:'Pembayaran',  labelKo:'결제',   labelZhTw:'付款'},
    {key:'creditcard', label:'カード', labelEn:'Card',labelEs:'Tarjeta',labelPt:'Cartão',labelVi:'Thẻ',labelTh:'บัตร',labelId:'Kartu',    labelKo:'카드', labelZhTw:'信用卡', pro:true},
    {key:'piggybank',  label:'貯金',   labelEn:'Savings',labelEs:'Ahorros',labelPt:'Poupança',labelVi:'Tiết kiệm',labelTh:'ออมเงิน',labelId:'Tabungan', labelKo:'저축', labelZhTw:'存錢',   pro:true},
  ]},
  {label:'健康・医療',labelEn:'Health & Medical',labelEs:'Salud y médico',labelPt:'Saúde e médico',labelVi:'Sức khỏe và y tế',labelTh:'สุขภาพและการแพทย์',labelId:'Kesehatan & Medis',labelKo:'건강·의료',labelZhTw:'健康、醫療',icons:[
    {key:'hospital', label:'病院',       labelEn:'Hospital',labelEs:'Hospital',labelPt:'Hospital',labelVi:'Bệnh viện',labelTh:'โรงพยาบาล',labelId:'Rumah sakit', labelKo:'병원',   labelZhTw:'醫院'},
    {key:'medicine', label:'薬',         labelEn:'Medicine',labelEs:'Medicina',labelPt:'Remédio',labelVi:'Thuốc',labelTh:'ยา',labelId:'Obat', labelKo:'약',     labelZhTw:'藥物'},
    {key:'exercise', label:'運動',       labelEn:'Exercise',labelEs:'Ejercicio',labelPt:'Exercício',labelVi:'Tập thể dục',labelTh:'ออกกำลังกาย',labelId:'Olahraga', labelKo:'운동',   labelZhTw:'運動'},
    {key:'running',  label:'ランニング', labelEn:'Running',labelEs:'Correr',labelPt:'Corrida',labelVi:'Chạy bộ',labelTh:'วิ่ง',labelId:'Lari',  labelKo:'러닝',   labelZhTw:'跑步'},
    {key:'yoga',     label:'ヨガ',       labelEn:'Yoga',labelEs:'Yoga',labelPt:'Yoga',labelVi:'Yoga',labelTh:'โยคะ',labelId:'Yoga',     labelKo:'요가',   labelZhTw:'瑜珈'},
    {key:'bicycle',  label:'自転車',     labelEn:'Cycling',labelEs:'Ciclismo',labelPt:'Ciclismo',labelVi:'Đạp xe',labelTh:'ปั่นจักรยาน',labelId:'Bersepeda',  labelKo:'자전거', labelZhTw:'騎自行車'},
  ]},
  {label:'その他',labelEn:'Other',labelEs:'Otro',labelPt:'Outro',labelVi:'Khác',labelTh:'อื่นๆ',labelId:'Lainnya',labelKo:'기타',labelZhTw:'其他',icons:[
    {key:'travel',   label:'移動',       labelEn:'Travel',labelEs:'Desplazamiento',labelPt:'Deslocamento',labelVi:'Di chuyển',labelTh:'เดินทาง',labelId:'Perjalanan', labelKo:'이동',   labelZhTw:'移動'},
    {key:'train',    label:'電車',       labelEn:'Train',labelEs:'Tren',labelPt:'Trem',labelVi:'Tàu điện',labelTh:'รถไฟ',labelId:'Kereta',  labelKo:'전철',   labelZhTw:'電車'},
    {key:'music',    label:'音楽',       labelEn:'Music',labelEs:'Música',labelPt:'Música',labelVi:'Âm nhạc',labelTh:'ดนตรี',labelId:'Musik',  labelKo:'음악',   labelZhTw:'音樂'},
    {key:'game',     label:'ゲーム',     labelEn:'Game',labelEs:'Juego',labelPt:'Jogo',labelVi:'Trò chơi',labelTh:'เกม',labelId:'Game',   labelKo:'게임',   labelZhTw:'遊戲'},
    {key:'gift',     label:'プレゼント', labelEn:'Gift',labelEs:'Regalo',labelPt:'Presente',labelVi:'Quà tặng',labelTh:'ของขวัญ',labelId:'Hadiah',   labelKo:'선물',   labelZhTw:'禮物'},
    {key:'scissors', label:'趣味',       labelEn:'Hobby',labelEs:'Pasatiempo',labelPt:'Hobby',labelVi:'Sở thích',labelTh:'งานอดิเรก',labelId:'Hobi',  labelKo:'취미',   labelZhTw:'興趣'},
    {key:'camera',   label:'カメラ',     labelEn:'Camera',labelEs:'Cámara',labelPt:'Câmera',labelVi:'Máy ảnh',labelTh:'กล้อง',labelId:'Kamera', labelKo:'카메라', labelZhTw:'相機'},
    {key:'question', label:'その他',     labelEn:'Other',labelEs:'Otro',labelPt:'Outro',labelVi:'Khác',labelTh:'อื่นๆ',labelId:'Lainnya',  labelKo:'기타',   labelZhTw:'其他'},
  ]},
  {label:'趣味・スポーツ',labelEn:'Hobbies & Sports',labelEs:'Pasatiempos y deportes',labelPt:'Hobbies e esportes',labelVi:'Sở thích và thể thao',labelTh:'งานอดิเรกและกีฬา',labelId:'Hobi & Olahraga',labelKo:'취미·스포츠',labelZhTw:'興趣、運動',icons:[
    {key:'guitar',     label:'ギター',     labelEn:'Guitar',labelEs:'Guitarra',labelPt:'Violão',labelVi:'Guitar',labelTh:'กีตาร์',labelId:'Gitar',     labelKo:'기타(악기)', labelZhTw:'吉他',   pro:true},
    {key:'basketball', label:'バスケ',     labelEn:'Basketball',labelEs:'Básquetbol',labelPt:'Basquete',labelVi:'Bóng rổ',labelTh:'บาสเกตบอล',labelId:'Basket', labelKo:'농구',       labelZhTw:'籃球',   pro:true},
    {key:'soccer',     label:'サッカー',   labelEn:'Soccer',labelEs:'Fútbol',labelPt:'Futebol',labelVi:'Bóng đá',labelTh:'ฟุตบอล',labelId:'Sepak bola',     labelKo:'축구',       labelZhTw:'足球',   pro:true},
    {key:'volleyball', label:'バレー',     labelEn:'Volleyball',labelEs:'Vóleibol',labelPt:'Vôlei',labelVi:'Bóng chuyền',labelTh:'วอลเลย์บอล',labelId:'Voli', labelKo:'배구',       labelZhTw:'排球',   pro:true},
    {key:'paint',      label:'アート',     labelEn:'Art',labelEs:'Arte',labelPt:'Arte',labelVi:'Nghệ thuật',labelTh:'ศิลปะ',labelId:'Seni',        labelKo:'미술',       labelZhTw:'藝術',   pro:true},
    {key:'rocket',     label:'挑戦',       labelEn:'Challenge',labelEs:'Desafío',labelPt:'Desafio',labelVi:'Thử thách',labelTh:'ความท้าทาย',labelId:'Tantangan',  labelKo:'도전',       labelZhTw:'挑戰',   pro:true},
  ]},
  {label:'生き物・自然',labelEn:'Animals & Nature',labelEs:'Animales y naturaleza',labelPt:'Animais e natureza',labelVi:'Động vật và thiên nhiên',labelTh:'สัตว์และธรรมชาติ',labelId:'Hewan & Alam',labelKo:'동물·자연',labelZhTw:'動物、自然',icons:[
    {key:'cat',    label:'猫',     labelEn:'Cat',labelEs:'Gato',labelPt:'Gato',labelVi:'Mèo',labelTh:'แมว',labelId:'Kucing',     labelKo:'고양이', labelZhTw:'貓',   pro:true},
    {key:'dog',    label:'犬',     labelEn:'Dog',labelEs:'Perro',labelPt:'Cachorro',labelVi:'Chó',labelTh:'หมา',labelId:'Anjing',     labelKo:'강아지', labelZhTw:'狗',   pro:true},
    {key:'bird',   label:'鳥',     labelEn:'Bird',labelEs:'Ave',labelPt:'Pássaro',labelVi:'Chim',labelTh:'นก',labelId:'Burung',    labelKo:'새',     labelZhTw:'鳥',   pro:true},
    {key:'fish',   label:'魚',     labelEn:'Fish',labelEs:'Pez',labelPt:'Peixe',labelVi:'Cá',labelTh:'ปลา',labelId:'Ikan',    labelKo:'물고기', labelZhTw:'魚',   pro:true},
    {key:'rabbit', label:'うさぎ', labelEn:'Rabbit',labelEs:'Conejo',labelPt:'Coelho',labelVi:'Thỏ',labelTh:'กระต่าย',labelId:'Kelinci',  labelKo:'토끼',   labelZhTw:'兔子', pro:true},
    {key:'flower', label:'花',     labelEn:'Flower',labelEs:'Flor',labelPt:'Flor',labelVi:'Hoa',labelTh:'ดอกไม้',labelId:'Bunga',  labelKo:'꽃',     labelZhTw:'花',   pro:true},
    {key:'tree',   label:'木',     labelEn:'Tree',labelEs:'Árbol',labelPt:'Árvore',labelVi:'Cây',labelTh:'ต้นไม้',labelId:'Pohon',    labelKo:'나무',   labelZhTw:'樹',   pro:true},
    {key:'sun',    label:'天気',   labelEn:'Weather',labelEs:'Clima',labelPt:'Clima',labelVi:'Thời tiết',labelTh:'สภาพอากาศ',labelId:'Cuaca', labelKo:'날씨',   labelZhTw:'天氣', pro:true},
  ]},
  {label:'おでかけ',labelEn:'Outings',labelEs:'Salidas',labelPt:'Passeios',labelVi:'Đi chơi',labelTh:'เที่ยว',labelId:'Jalan-jalan',labelKo:'외출',labelZhTw:'外出',icons:[
    {key:'airplane', label:'飛行機',   labelEn:'Flight',labelEs:'Vuelo',labelPt:'Voo',labelVi:'Chuyến bay',labelTh:'เที่ยวบิน',labelId:'Penerbangan',       labelKo:'비행기', labelZhTw:'飛機',   pro:true},
    {key:'bus',      label:'バス',     labelEn:'Bus',labelEs:'Autobús',labelPt:'Ônibus',labelVi:'Xe buýt',labelTh:'รถบัส',labelId:'Bus',          labelKo:'버스',   labelZhTw:'公車',   pro:true},
    {key:'boat',     label:'船',       labelEn:'Boat',labelEs:'Barco',labelPt:'Barco',labelVi:'Thuyền',labelTh:'เรือ',labelId:'Perahu',         labelKo:'배',     labelZhTw:'船',     pro:true},
    {key:'backpack', label:'旅行',     labelEn:'Trip',labelEs:'Viaje',labelPt:'Viagem',labelVi:'Du lịch',labelTh:'ท่องเที่ยว',labelId:'Wisata',         labelKo:'여행',   labelZhTw:'旅行',   pro:true},
    {key:'suitcase', label:'出張',     labelEn:'Business trip',labelEs:'Viaje de negocios',labelPt:'Viagem de negócios',labelVi:'Công tác',labelTh:'ทริปธุรกิจ',labelId:'Perjalanan bisnis',labelKo:'출장',   labelZhTw:'出差',   pro:true},
    {key:'location', label:'場所',     labelEn:'Location',labelEs:'Ubicación',labelPt:'Localização',labelVi:'Vị trí',labelTh:'ตำแหน่ง',labelId:'Lokasi',     labelKo:'장소',   labelZhTw:'地點',   pro:true},
    {key:'tent',     label:'キャンプ', labelEn:'Camping',labelEs:'Acampar',labelPt:'Acampar',labelVi:'Cắm trại',labelTh:'ตั้งแคมป์',labelId:'Berkemah',      labelKo:'캠핑',   labelZhTw:'露營',   pro:true},
    {key:'campfire', label:'焚き火',   labelEn:'Campfire',labelEs:'Fogata',labelPt:'Fogueira',labelVi:'Lửa trại',labelTh:'กองไฟ',labelId:'Api unggun',     labelKo:'모닥불', labelZhTw:'營火',   pro:true},
  ]},
];
const ICON_OPTIONS=ICON_CATEGORIES.flatMap(c=>c.icons);
const TASK_COLORS=[
  '',
  // 明るめ（パステル）
  '#F4A7B0','#F4AA80','#F4D47A','#A8D8B0','#90C4E0','#B8AADC','#DDB0CC','#D4C8B8',
  // 濃いめ（白文字映え）
  '#C4888E','#C47A5E','#C4A44A','#7A9E8A','#6A8FAF','#8F82B8','#A67899','#8F8880',
];
const APP_ICONS=[
  {id:'mint',    name:'ミント',           nameEn:'Mint',nameEs:'Menta',namePt:'Menta',nameVi:'Bạc hà',nameTh:'มินต์',nameId:'Mint',        nameKo:'민트',           nameZhTw:'薄荷綠',   file:'mint.png'},
  {id:'sage',    name:'セージグリーン',   nameEn:'Sage Green',nameEs:'Verde salvia',namePt:'Verde sálvia',nameVi:'Xanh xô thơm',nameTh:'เขียวเซจ',nameId:'Hijau Sage',  nameKo:'세이지 그린',    nameZhTw:'鼠尾草綠', file:'sage.png'},
  {id:'lilac',   name:'ライラック',       nameEn:'Lilac',nameEs:'Lila',namePt:'Lilás',nameVi:'Tím lilac',nameTh:'ม่วงไลแลค',nameId:'Ungu Lilac',       nameKo:'라일락',         nameZhTw:'紫丁香',   file:'lilac.png'},
  {id:'rose',    name:'ダスティローズ',   nameEn:'Dusty Rose',nameEs:'Rosa empolvado',namePt:'Rosa empoeirado',nameVi:'Hồng phấn',nameTh:'ชมพูฝุ่น',nameId:'Merah Muda Pudar',  nameKo:'더스티 로즈',    nameZhTw:'霧粉玫瑰', file:'rose.png'},
  {id:'dusty',   name:'ダスティブルー',   nameEn:'Dusty Blue',nameEs:'Azul empolvado',namePt:'Azul empoeirado',nameVi:'Xanh phấn',nameTh:'ฟ้าฝุ่น',nameId:'Biru Pudar',  nameKo:'더스티 블루',    nameZhTw:'霧藍色',   file:'dusty.png'},
  {id:'apricot', name:'アプリコット',     nameEn:'Apricot',nameEs:'Albaricoque',namePt:'Damasco',nameVi:'Cam mơ',nameTh:'ส้มแอปริคอต',nameId:'Aprikot',     nameKo:'애프리콧',       nameZhTw:'杏桃色',   file:'apricot.png'},
  {id:'greige',  name:'グレージュ',       nameEn:'Greige',nameEs:'Gris beige',namePt:'Bege acinzentado',nameVi:'Be xám',nameTh:'เบจเทา',nameId:'Krem Abu-abu',      nameKo:'그레이지',       nameZhTw:'灰卡其',   file:'greige.png'},
  {id:'charcoal',name:'チャコールグレー', nameEn:'Charcoal Gray',nameEs:'Gris carbón',namePt:'Cinza carvão',nameVi:'Xám than',nameTh:'เทาถ่าน',nameId:'Abu-abu Arang', nameKo:'차콜 그레이',  nameZhTw:'炭灰色',   file:'charcoal.png'},
  {id:'mocha',   name:'モカベージュ',     nameEn:'Mocha Beige',nameEs:'Beige moca',namePt:'Bege moca',nameVi:'Be mocha',nameTh:'เบจมอคค่า',nameId:'Krem Mocha', nameKo:'모카 베이지',    nameZhTw:'摩卡米',   file:'mocha.png'},
];
const THEMES=[
  {id:'mint',    name:'ミント',             nameEn:'Mint',nameEs:'Menta',namePt:'Menta',nameVi:'Bạc hà',nameTh:'มินต์',nameId:'Mint',           nameKo:'민트',           nameZhTw:'薄荷綠',   color:'#94CFC8'},
  {id:'coral',   name:'コーラルピンク',     nameEn:'Coral Pink',nameEs:'Rosa coral',namePt:'Rosa coral',nameVi:'Hồng san hô',nameTh:'ชมพูปะการัง',nameId:'Pink Karang',     nameKo:'코랄 핑크',      nameZhTw:'珊瑚粉',   color:'#E88878'},
  {id:'sunset',  name:'サンセットオレンジ', nameEn:'Sunset Orange',nameEs:'Naranja atardecer',namePt:'Laranja pôr do sol',nameVi:'Cam hoàng hôn',nameTh:'ส้มพระอาทิตย์ตก',nameId:'Oranye Senja',  nameKo:'선셋 오렌지',    nameZhTw:'夕陽橙',   color:'#E8906A'},
  {id:'forest',  name:'フォレストグリーン', nameEn:'Forest Green',nameEs:'Verde bosque',namePt:'Verde floresta',nameVi:'Xanh rừng',nameTh:'เขียวป่า',nameId:'Hijau Hutan',   nameKo:'포레스트 그린',  nameZhTw:'森林綠',   color:'#5A8A6A'},
  {id:'sky',     name:'スカイブルー',       nameEn:'Sky Blue',nameEs:'Azul cielo',namePt:'Azul céu',nameVi:'Xanh da trời',nameTh:'ฟ้า',nameId:'Biru Langit',       nameKo:'스카이 블루',    nameZhTw:'天空藍',   color:'#7CB9E8'},
  {id:'navy',    name:'ネイビー',           nameEn:'Navy',nameEs:'Azul marino',namePt:'Azul marinho',nameVi:'Xanh navy',nameTh:'น้ำเงินกรมท่า',nameId:'Biru Dongker',           nameKo:'네이비',         nameZhTw:'海軍藍',   color:'#5F7EA8'},
  {id:'lavender',name:'ラベンダー',         nameEn:'Lavender',nameEs:'Lavanda',namePt:'Lavanda',nameVi:'Oải hương',nameTh:'ลาเวนเดอร์',nameId:'Lavender',       nameKo:'라벤더',         nameZhTw:'薰衣草紫', color:'#9B8EC4'},
  {id:'peach',   name:'ピーチ',             nameEn:'Peach',nameEs:'Durazno',namePt:'Pêssego',nameVi:'Đào',nameTh:'พีช',nameId:'Persik',          nameKo:'피치',           nameZhTw:'蜜桃色',   color:'#E8A0B0'},
  {id:'mono',    name:'モノクロ',           nameEn:'Monochrome',nameEs:'Monocromo',namePt:'Monocromático',nameVi:'Đơn sắc',nameTh:'โมโนโครม',nameId:'Monokrom',     nameKo:'모노크롬',       nameZhTw:'黑白灰',   color:'#666666'},
];

function getTaskIcon(key:string){
  const m={task:AppIcons.task,shopping:AppIcons.shopping,food:AppIcons.food,
    clean:AppIcons.clean,work:AppIcons.work,travel:AppIcons.travel,
    rest:AppIcons.rest,sleep:AppIcons.sleep,calendar:AppIcons.calendar,
    question:AppIcons.question,music:AppIcons.music,book:AppIcons.book,
    exercise:AppIcons.exercise,health:AppIcons.health,phone:AppIcons.phone,
    home:AppIcons.home,study:AppIcons.study,money:AppIcons.money,
    game:AppIcons.game,camera:AppIcons.camera,
    washing:AppIcons.washing,cooking:AppIcons.cooking,paw:AppIcons.paw,
    medicine:AppIcons.medicine,hospital:AppIcons.hospital,payment:AppIcons.payment,
    document:AppIcons.document,mail:AppIcons.mail,meeting:AppIcons.meeting,
    train:AppIcons.train,gift:AppIcons.gift,scissors:AppIcons.scissors,
    running:AppIcons.running,yoga:AppIcons.yoga,bicycle:AppIcons.bicycle,
    guitar:AppIcons.guitar,basketball:AppIcons.basketball,soccer:AppIcons.soccer,
    volleyball:AppIcons.volleyball,paint:AppIcons.paint,rocket:AppIcons.rocket,
    cat:AppIcons.cat,dog:AppIcons.dog,bird:AppIcons.bird,fish:AppIcons.fish,
    rabbit:AppIcons.rabbit,flower:AppIcons.flower,tree:AppIcons.tree,sun:AppIcons.sun,
    airplane:AppIcons.airplane,bus:AppIcons.bus,boat:AppIcons.boat,
    backpack:AppIcons.backpack,suitcase:AppIcons.suitcase,location:AppIcons.location,
    tent:AppIcons.tent,campfire:AppIcons.campfire,cake:AppIcons.cake,pizza:AppIcons.pizza,
    bathtub:AppIcons.bathtub,bed:AppIcons.bed,creditcard:AppIcons.creditcard,piggybank:AppIcons.piggybank,
  } as Record<string,typeof AppIcons.task>;
  return m[key]??AppIcons.task;
}
function defaultIconKey(name:string):string {
  if(/昼寝|仮眠/.test(name)||/\b(nap|siesta)\b/i.test(name)||/낮잠|선잠/.test(name)||/午睡|小睡/.test(name)||/siesta|dormir\s*la\s*siesta/i.test(name)||/soneca|cochilo/i.test(name)||/ngủ\s*trưa|chợp\s*mắt/i.test(name)||/งีบ|งีบหลับ/.test(name)||/tidur\s*siang/i.test(name)) return 'rest';
  if(/料理|炊事|下ごしらえ|献立|仕込み|クッキング/.test(name)||/\b(cook|cooking|recipe|meal\s*prep)\b/i.test(name)||/요리|레시피|반찬\s*준비/.test(name)||/煮飯|做菜|料理|食譜/.test(name)||/cocinar|cocina|receta/i.test(name)||/cozinhar|cozinha|receita/i.test(name)||/nấu\s*ăn|nấu|công\s*thức/i.test(name)||/ทำอาหาร|ทำกับข้าว|สูตรอาหาร/.test(name)||/memasak|masak|resep/i.test(name)) return 'cooking';
  if(/食|飯|昼|夕|朝|ご飯|食事|弁当|外食|レストラン|カフェ|ランチ|ディナー|おやつ|間食|軽食|夜食|スナック|焼肉|寿司|ラーメン|うどん|そば|パン|コーヒー|飲み物|ドリンク|居酒屋|コンビニ飯/.test(name)||/\b(breakfast|lunch|dinner|brunch|snack|meal|eat|eating|restaurant|cafe|coffee|drink)\b/i.test(name)||/식사|밥|아침|점심|저녁|간식|야식|외식|레스토랑|카페|커피|음료|맛집|치킨|삼겹살|국수|라면|빵/.test(name)||/吃飯|早餐|午餐|晚餐|宵夜|點心|外食|餐廳|咖啡廳|咖啡|飲料|小吃|火鍋|燒烤|拉麵|麵包/.test(name)||/desayuno|desayunar|almuerzo|almorzar|comida|cena|merienda|comer|restaurante|cafe|café|bebida/i.test(name)||/cafe\s*da\s*manha|café\s*da\s*manhã|almoco|almoço|almocar|almoçar|jantar|lanche|comer|restaurante|café|bebida/i.test(name)||/bữa\s*sáng|bữa\s*trưa|bữa\s*tối|ăn\s*vặt|ăn|nhà\s*hàng|quán\s*cà\s*phê|cà\s*phê|đồ\s*uống/i.test(name)||/อาหารเช้า|อาหารกลางวัน|อาหารเย็น|ของว่าง|กิน|ทานอาหาร|ร้านอาหาร|คาเฟ่|กาแฟ|เครื่องดื่ม/.test(name)||/sarapan|makan\s*siang|makan\s*malam|camilan|makan|restoran|kafe|kopi|minuman/i.test(name)) return 'food';
  if(/洗濯|乾燥機|乾かす|たたむ|洗い物/.test(name)||/\b(laundry|washing)\b/i.test(name)||/빨래|세탁|건조기/.test(name)||/洗衣服|洗衣|烘乾/.test(name)||/lavar\s*la\s*ropa|lavanderia|lavandería|ropa/i.test(name)||/lavar\s*roupa|lavanderia|roupa/i.test(name)||/giặt\s*đồ|giặt\s*ủi|quần\s*áo/i.test(name)||/ซักผ้า|ซักรีด|ผ้า/.test(name)||/mencuci\s*baju|laundry|cucian/i.test(name)) return 'washing';
  if(/掃除|片付|家事|整理|整頓|ゴミ|ゴミ出し|掃く|拭く|クリーニング/.test(name)||/\b(clean|cleaning|tidy|tidying|chores?|trash|garbage)\b/i.test(name)||/청소|정리|정돈|쓰레기|분리수거|집안일/.test(name)||/打掃|整理|清潔|收拾|垃圾|家事/.test(name)||/limpiar|limpieza|ordenar|basura|quehaceres/i.test(name)||/limpar|limpeza|arrumar|lixo|tarefas\s*domesticas|tarefas\s*domésticas/i.test(name)||/dọn\s*dẹp|dọn\s*nhà|rác|việc\s*nhà/i.test(name)||/ทำความสะอาด|จัดบ้าน|ขยะ|งานบ้าน/.test(name)||/bersih-bersih|membersihkan|beres-beres|sampah|pekerjaan\s*rumah/i.test(name)) return 'clean';
  if(/散歩|ペット|犬|猫|ハムスター|うさぎ|鳥|動物/.test(name)||/\b(walk\s*the\s*dog|dog\s*walk|pet|dog|cat|hamster|rabbit)\b/i.test(name)||/산책|반려동물|강아지|고양이|햄스터|토끼/.test(name)||/散步|寵物|遛狗|貓|狗|兔子/.test(name)||/pasear\s*al\s*perro|mascota|perro|gato|conejo|hamster|hámster/i.test(name)||/passear\s*com\s*o\s*cachorro|animal\s*de\s*estimacao|animal\s*de\s*estimação|cachorro|gato|coelho|hamster/i.test(name)||/dắt\s*chó\s*đi\s*dạo|thú\s*cưng|chó|mèo|thỏ/i.test(name)||/พาสุนัขเดินเล่น|สัตว์เลี้ยง|สุนัข|แมว|กระต่าย/.test(name)||/jalan-jalan\s*anjing|hewan\s*peliharaan|anjing|kucing|kelinci/i.test(name)) return 'paw';
  if(/走|ジョギング|ランニング|マラソン|ジョグ/.test(name)||/\b(run|running|jog|jogging|marathon)\b/i.test(name)||/달리기|조깅|러닝|마라톤/.test(name)||/跑步|慢跑|馬拉松/.test(name)||/correr|carrera|jogging|maraton|maratón/i.test(name)||/correr|corrida|jogging|maratona/i.test(name)||/chạy\s*bộ|chạy|marathon/i.test(name)||/วิ่ง|จ๊อกกิ้ง|มาราธอน/.test(name)||/lari|jogging|maraton/i.test(name)) return 'running';
  if(/自転車|サイクリング|チャリ|ロードバイク/.test(name)||/\b(bike|biking|cycling|bicycle)\b/i.test(name)||/자전거|사이클링/.test(name)||/腳踏車|自行車|單車|騎車/.test(name)||/bicicleta|ciclismo|bici/i.test(name)||/bicicleta|ciclismo|bike/i.test(name)||/xe\s*đạp|đạp\s*xe/i.test(name)||/จักรยาน|ปั่นจักรยาน/.test(name)||/sepeda|bersepeda/i.test(name)) return 'bicycle';
  if(/ヨガ|ストレッチ|瞑想|深呼吸|マインドフル/.test(name)||/\b(yoga|stretch|stretching|meditation|meditate|mindfulness)\b/i.test(name)||/요가|스트레칭|명상/.test(name)||/瑜珈|伸展|冥想/.test(name)||/yoga|estiramiento|meditacion|meditación|meditar/i.test(name)||/ioga|alongamento|meditacao|meditação|meditar/i.test(name)||/yoga|giãn\s*cơ|thiền/i.test(name)||/โยคะ|ยืดกล้ามเนื้อ|สมาธิ/.test(name)||/yoga|peregangan|meditasi/i.test(name)) return 'yoga';
  if(/筋トレ|ジム|ウエイト|ダンベル|トレーニング|スポーツ|水泳|泳|運動|腕立て|スクワット|腹筋|プール|バドミントン|テニス|サッカー|野球|バスケ|フットサル|卓球|バレー/.test(name)||/\b(workout|gym|weight\s*training|dumbbell|training|exercise|swim|swimming|tennis|soccer|football|basketball|baseball|volleyball)\b/i.test(name)||/헬스|운동|헬스장|웨이트|덤벨|수영|테니스|축구|야구|농구|배구|탁구/.test(name)||/健身|運動|重訓|游泳|網球|足球|棒球|籃球|排球|桌球/.test(name)||/entrenar|entrenamiento|gimnasio|gym|pesas|ejercicio|nadar|natacion|natación|tenis|futbol|fútbol|baloncesto|beisbol|béisbol|voleibol/i.test(name)||/treinar|treino|academia|musculacao|musculação|halteres|exercicio|exercício|nadar|natacao|natação|tenis|tênis|futebol|basquete|beisebol|volei|vôlei/i.test(name)||/tập\s*gym|tập\s*luyện|gym|tạ|thể\s*dục|bơi|quần\s*vợt|bóng\s*đá|bóng\s*rổ|bóng\s*chày|bóng\s*chuyền/i.test(name)||/ออกกำลังกาย|ยิม|เวทเทรนนิ่ง|กีฬา|ว่ายน้ำ|เทนนิส|ฟุตบอล|บาสเก็ตบอล|วอลเลย์บอล/.test(name)||/olahraga|gym|angkat\s*beban|latihan|berenang|tenis|sepak\s*bola|basket|voli/i.test(name)) return 'exercise';
  if(/薬|服薬|サプリ|点眼|塗り薬|飲み薬|処方/.test(name)||/\b(medicine|medication|pill|supplement)\b/i.test(name)||/약|영양제|복용/.test(name)||/藥|吃藥|保健品|營養品/.test(name)||/medicina|medicamento|pastilla|suplemento/i.test(name)||/remedio|remédio|medicamento|comprimido|suplemento/i.test(name)||/thuốc|uống\s*thuốc|thực\s*phẩm\s*chức\s*năng/i.test(name)||/ยา|กินยา|อาหารเสริม/.test(name)||/obat|minum\s*obat|suplemen/i.test(name)) return 'medicine';
  if(/病院|診察|通院|クリニック|歯医者|健診|人間ドック|予防接種|ワクチン|検診/.test(name)||/\b(hospital|doctor|clinic|dentist|checkup|vaccine|vaccination)\b/i.test(name)||/병원|진료|치과|검진|예방접종|백신/.test(name)||/醫院|看診|看醫生|牙醫|健檢|疫苗|回診/.test(name)||/hospital|medico|médico|clinica|clínica|dentista|revision|revisión|vacuna/i.test(name)||/hospital|medico|médico|clinica|clínica|dentista|check-up|vacina/i.test(name)||/bệnh\s*viện|bác\s*sĩ|phòng\s*khám|nha\s*sĩ|khám\s*sức\s*khỏe|tiêm\s*vắc\s*xin/i.test(name)||/โรงพยาบาล|หมอ|คลินิก|ทันตแพทย์|ตรวจสุขภาพ|ฉีดวัคซีน/.test(name)||/rumah\s*sakit|dokter|klinik|dokter\s*gigi|medical\s*check\s*up|vaksin/i.test(name)) return 'hospital';
  if(/会議|ミーティング|打ち合わせ|MTG|Zoom|zoom|オンライン会議|面接|1on1/.test(name)||/\b(meeting|zoom|interview|standup|1on1|1-on-1)\b/i.test(name)||/회의|미팅|면접|화상회의/.test(name)||/會議|開會|面試|視訊會議/.test(name)||/reunion|reunión|junta|entrevista|zoom/i.test(name)||/reuniao|reunião|entrevista|zoom/i.test(name)||/họp|cuộc\s*họp|phỏng\s*vấn|zoom/i.test(name)||/ประชุม|สัมภาษณ์|ซูม/.test(name)||/rapat|wawancara|zoom/i.test(name)) return 'meeting';
  if(/メール|mail|Slack|slack|チャット|DM|メッセージ/.test(name)||/\b(email|mail|slack|chat|message)\b/i.test(name)||/메일|이메일|채팅|메시지/.test(name)||/郵件|信箱|訊息|聊天/.test(name)||/correo|email|correo\s*electronico|correo\s*electrónico|slack|chat|mensaje/i.test(name)||/e-mail|correio\s*eletronico|correio\s*eletrônico|slack|chat|mensagem/i.test(name)||/email|thư\s*điện\s*tử|slack|trò\s*chuyện|tin\s*nhắn/i.test(name)||/อีเมล|แชท|ข้อความ/.test(name)||/email|surel|slack|chat|pesan/i.test(name)) return 'mail';
  if(/書類|資料|レポート|申請|手続|契約|履歴書|明細|議事録/.test(name)||/\b(document|report|paperwork|contract|resume|invoice|minutes)\b/i.test(name)||/서류|자료|보고서|계약서|이력서/.test(name)||/文件|資料|報告|申請|合約|履歷/.test(name)||/documento|informe|reporte|papeleo|contrato|curriculum|currículum|factura/i.test(name)||/documento|relatorio|relatório|papelada|contrato|curriculo|currículo|fatura/i.test(name)||/tài\s*liệu|báo\s*cáo|hợp\s*đồng|sơ\s*yếu\s*lý\s*lịch|hóa\s*đơn/i.test(name)||/เอกสาร|รายงาน|สัญญา|เรซูเม่|ใบแจ้งหนี้/.test(name)||/dokumen|laporan|kontrak|resume|tagihan/i.test(name)) return 'document';
  if(/仕事|業務|出社|退社|プレゼン|報告|リモート|在宅|テレワーク|副業|バイト|アルバイト/.test(name)||/\b(work|office|presentation|remote\s*work|telework|shift)\b/i.test(name)||/일|업무|출근|퇴근|재택근무|아르바이트|알바/.test(name)||/工作|上班|下班|遠端工作|打工|兼職/.test(name)||/trabajo|oficina|presentacion|presentación|teletrabajo|turno/i.test(name)||/trabalho|escritorio|escritório|apresentacao|apresentação|home\s*office|turno/i.test(name)||/công\s*việc|văn\s*phòng|thuyết\s*trình|làm\s*việc\s*từ\s*xa|ca\s*làm/i.test(name)||/งาน|ออฟฟิศ|นำเสนอ|ทำงานจากที่บ้าน|กะ/.test(name)||/kerja|kantor|presentasi|kerja\s*dari\s*rumah|shift/i.test(name)) return 'work';
  if(/買い物|ショッピング|スーパー|購入|ドラッグストア|薬局|日用品|コンビニ/.test(name)||/\b(shopping|shop|buy|groceries|grocery|store|pharmacy|drugstore)\b/i.test(name)||/쇼핑|장보기|마트|편의점|약국|생필품/.test(name)||/購物|買東西|超市|藥局|超商|日用品/.test(name)||/compras|comprar|supermercado|tienda|farmacia/i.test(name)||/compras|comprar|supermercado|loja|farmacia|farmácia/i.test(name)||/mua\s*sắm|mua|siêu\s*thị|cửa\s*hàng|hiệu\s*thuốc/i.test(name)||/ช้อปปิ้ง|ซื้อของ|ซูเปอร์มาร์เก็ต|ร้านค้า|ร้านขายยา/.test(name)||/belanja|beli|supermarket|toko|apotek/i.test(name)) return 'shopping';
  if(/支払|振込|請求|引落|家賃|税金|保険|年金|水道|電気|ガス|公共料金/.test(name)||/\b(pay|payment|bill|bills|rent|tax|taxes|insurance|utility|utilities)\b/i.test(name)||/결제|납부|이체|공과금|월세|세금|보험료/.test(name)||/繳費|付款|轉帳|房租|稅金|保險費|水電費/.test(name)||/pagar|pago|factura|renta|alquiler|impuesto|seguro/i.test(name)||/pagar|pagamento|conta|aluguel|imposto|seguro/i.test(name)||/thanh\s*toán|hóa\s*đơn|tiền\s*thuê\s*nhà|thuế|bảo\s*hiểm/i.test(name)||/จ่ายเงิน|บิล|ค่าเช่า|ภาษี|ประกัน/.test(name)||/bayar|pembayaran|tagihan|sewa|pajak|asuransi/i.test(name)) return 'payment';
  if(/お金|給料|貯金|節約|予算|銀行|ATM|家計|投資|株|収入|出費/.test(name)||/\b(money|salary|savings|budget|bank|atm|investment|stocks?)\b/i.test(name)||/돈|월급|저축|예산|은행|투자|주식/.test(name)||/錢|薪水|存錢|預算|銀行|投資|股票/.test(name)||/dinero|salario|ahorro|presupuesto|banco|inversion|inversión/i.test(name)||/dinheiro|salario|salário|poupanca|poupança|orcamento|orçamento|banco|investimento/i.test(name)||/tiền|lương|tiết\s*kiệm|ngân\s*sách|ngân\s*hàng|đầu\s*tư/i.test(name)||/เงิน|เงินเดือน|เงินออม|งบประมาณ|ธนาคาร|ลงทุน/.test(name)||/uang|gaji|tabungan|anggaran|bank|investasi/i.test(name)) return 'money';
  if(/読書|マンガ|漫画|雑誌|電子書籍|Kindle/.test(name)||/\b(read|reading|book|novel|comic|magazine|kindle)\b/i.test(name)||/독서|책|만화|잡지/.test(name)||/看書|閱讀|漫畫|雜誌/.test(name)||/leer|lectura|libro|novela|comic|cómic|revista/i.test(name)||/ler|leitura|livro|romance|quadrinhos|revista/i.test(name)||/đọc\s*sách|sách|tiểu\s*thuyết|truyện\s*tranh|tạp\s*chí/i.test(name)||/อ่านหนังสือ|หนังสือ|นิยาย|การ์ตูน|นิตยสาร/.test(name)||/membaca|baca|buku|novel|komik|majalah/i.test(name)) return 'book';
  if(/勉強|学習|テスト|試験|宿題|課題|授業|講義|英語|英会話|資格|TOEIC|検定|塾|学校|登校|下校|学院/.test(name)||/\b(study|studying|homework|exam|test|class|lecture|school|course)\b/i.test(name)||/공부|시험|숙제|과제|수업|학교|학원/.test(name)||/讀書|念書|考試|作業|上課|學校|補習/.test(name)||/estudiar|estudio|tarea|examen|clase|escuela|curso/i.test(name)||/estudar|estudo|dever\s*de\s*casa|prova|aula|escola|curso/i.test(name)||/học|học\s*tập|bài\s*tập|bài\s*kiểm\s*tra|lớp\s*học|trường|khóa\s*học/i.test(name)||/เรียน|การบ้าน|สอบ|ห้องเรียน|โรงเรียน|คอร์ส/.test(name)||/belajar|tugas|ujian|kelas|sekolah|kursus/i.test(name)) return 'study';
  if(/電話|通話|電話する|問い合わせ|コール/.test(name)||/\b(call|phone\s*call|phone)\b/i.test(name)||/전화|통화/.test(name)||/打電話|電話/.test(name)||/llamar|llamada|telefono|teléfono/i.test(name)||/ligar|ligacao|ligação|telefone/i.test(name)||/gọi\s*điện|cuộc\s*gọi|điện\s*thoại/i.test(name)||/โทร|โทรศัพท์/.test(name)||/telepon|menelepon/i.test(name)) return 'phone';
  if(/音楽|歌|ピアノ|ギター|ライブ|コンサート|バンド|作曲|楽器|演奏/.test(name)||/\b(music|song|piano|guitar|concert|band)\b/i.test(name)||/음악|노래|피아노|기타|공연|콘서트/.test(name)||/音樂|唱歌|鋼琴|吉他|演唱會|樂團/.test(name)||/musica|música|cancion|canción|piano|guitarra|concierto|banda/i.test(name)||/musica|música|cancao|canção|piano|violao|violão|show|banda/i.test(name)||/âm\s*nhạc|bài\s*hát|piano|guitar|hòa\s*nhạc|ban\s*nhạc/i.test(name)||/เพลง|ดนตรี|เปียโน|กีตาร์|คอนเสิร์ต|วงดนตรี/.test(name)||/musik|lagu|piano|gitar|konser|band/i.test(name)) return 'music';
  if(/電車|バス|地下鉄|新幹線|乗り換え/.test(name)||/\b(train|subway|bus|transfer)\b/i.test(name)||/지하철|버스|기차|환승/.test(name)||/火車|捷運|公車|轉乘/.test(name)||/tren|metro|autobus|autobús|transbordo/i.test(name)||/trem|metro|metrô|onibus|ônibus|baldeacao|baldeação/i.test(name)||/tàu\s*hỏa|tàu\s*điện\s*ngầm|xe\s*buýt|chuyển\s*tuyến/i.test(name)||/รถไฟ|รถไฟฟ้า|รถเมล์|ต่อรถ/.test(name)||/kereta|kereta\s*bawah\s*tanah|bus|transit/i.test(name)) return 'train';
  if(/移動|車|ドライブ|送迎|迎え|飛行機|空港/.test(name)||/\b(drive|driving|car|airport|flight|pick\s*up|pickup|drop\s*off)\b/i.test(name)||/이동|운전|차|공항|비행기/.test(name)||/開車|接送|飛機|機場/.test(name)||/conducir|coche|carro|auto|aeropuerto|vuelo|recoger/i.test(name)||/dirigir|carro|aeroporto|voo|buscar/i.test(name)||/lái\s*xe|ô\s*tô|sân\s*bay|chuyến\s*bay|đón/i.test(name)||/ขับรถ|รถยนต์|สนามบิน|เที่ยวบิน|ไปรับ/.test(name)||/menyetir|mobil|bandara|penerbangan|jemput/i.test(name)) return 'travel';
  if(/プレゼント|ギフト|贈り物|お祝い|誕生日|バレンタイン|ホワイトデー|お土産/.test(name)||/\b(gift|present|birthday|anniversary|souvenir)\b/i.test(name)||/선물|생일|기념일/.test(name)||/禮物|生日|紀念日|伴手禮/.test(name)||/regalo|cumpleanos|cumpleaños|aniversario|souvenir/i.test(name)||/presente|aniversario|aniversário|lembrancinha/i.test(name)||/quà|quà\s*tặng|sinh\s*nhật|kỷ\s*niệm/i.test(name)||/ของขวัญ|วันเกิด|ครบรอบ/.test(name)||/hadiah|ulang\s*tahun|kado/i.test(name)) return 'gift';
  if(/ゲーム|スマホゲー|ゲーセン|Switch|Nintendo|プレステ/.test(name)||/\b(game|gaming|switch|nintendo|playstation)\b/i.test(name)||/게임/.test(name)||/遊戲|打電動/.test(name)||/juego|videojuego|nintendo|playstation/i.test(name)||/jogo|videogame|nintendo|playstation/i.test(name)||/trò\s*chơi|game|nintendo|playstation/i.test(name)||/เกม|นินเทนโด|เพลย์สเตชัน/.test(name)||/game|permainan|nintendo|playstation/i.test(name)) return 'game';
  if(/写真|撮影|カメラ/.test(name)||/\b(photo|photos|picture|camera)\b/i.test(name)||/사진|촬영|카메라/.test(name)||/拍照|照片|攝影/.test(name)||/foto|fotos|camara|cámara/i.test(name)||/foto|fotos|camera|câmera/i.test(name)||/ảnh|chụp\s*ảnh|máy\s*ảnh/i.test(name)||/ถ่ายรูป|รูปภาพ|กล้อง/.test(name)||/foto|kamera/i.test(name)) return 'camera';
  if(/休憩|仮眠|昼寝|ひと息|リラックス|のんびり|ゆっくり/.test(name)||/\b(break|relax|relaxing|rest)\b/i.test(name)||/휴식|쉬기|낮잠/.test(name)||/休息|放鬆|休憩/.test(name)||/descanso|relajar|relajarse/i.test(name)||/descanso|relaxar/i.test(name)||/nghỉ\s*ngơi|thư\s*giãn/i.test(name)||/พักผ่อน|ผ่อนคลาย/.test(name)||/istirahat|santai/i.test(name)) return 'rest';
  if(/就寝|おやすみ|睡眠|寝る/.test(name)||/\b(sleep|bedtime|bed)\b/i.test(name)||/취침|잠|수면/.test(name)||/睡覺|就寢|睡眠/.test(name)||/dormir|acostarse|cama/i.test(name)||/dormir|deitar|cama/i.test(name)||/ngủ|đi\s*ngủ|giường/i.test(name)||/นอน|เข้านอน|เตียง/.test(name)||/tidur|kasur/i.test(name)) return 'sleep';
  if(/健康|体重|体温|血圧|体調/.test(name)||/\b(health|weight|temperature|blood\s*pressure)\b/i.test(name)||/건강|체중|혈압/.test(name)||/健康|體重|血壓/.test(name)||/salud|peso|temperatura|presion\s*arterial|presión\s*arterial/i.test(name)||/saude|saúde|peso|temperatura|pressao\s*arterial|pressão\s*arterial/i.test(name)||/sức\s*khỏe|cân\s*nặng|nhiệt\s*độ|huyết\s*áp/i.test(name)||/สุขภาพ|น้ำหนัก|อุณหภูมิ|ความดัน/.test(name)||/kesehatan|berat\s*badan|suhu|tekanan\s*darah/i.test(name)) return 'health';
  return 'task';
}


// ── PickerCol (drum-roll time picker column) ──────────────────────────────────

const HOURS = Array.from({length:24},(_,i)=>String(i).padStart(2,'0'));
const MINS  = ['00','05','10','15','20','25','30','35','40','45','50','55'];

function PickerCol({items,value,onChange,keyboardMax,displayValue}:{items:string[];value:string;onChange:(v:string)=>void;keyboardMax:number;displayValue?:string}){
  // フォーカス中に入力欄へ「確定済みの桁数」（0〜2）を記録するref。2桁確定済みの状態で
  // さらに数字を打つと、そのままだと古い桁と結合して意図しない値になる（例:"50"の後に"2"を
  // 打つと"502"→clampされて予期しない値になる）ため、既に2桁確定済みなら新しい1桁だけで
  // 上書きする（"02"になる）。2桁未満ならこれまで通り結合する（フォーカス直後に"5"→"9"と
  // 打って"59"にする、のような連続入力は維持する）
  const composedRef=useRef(0);
  // ホイールは5分刻みの値しか持てないが、キーボード入力は1分単位の任意の値を許すため、
  // 透明な入力欄で「06分」のような5の倍数でない値を打つと、真下のホイールは最も近い
  // 5分刻み（例:05分）を表示し続け、透明な入力欄を通して違う数字が透けて重なって見える
  // 不具合があった。入力中（フォーカス中）はホイール側の中央行の文字を隠すことで回避する
  const [focused,setFocused]=useState(false);
  const H=44,SHOW=5,HALF=2;
  const N=items.length;
  // Triple the items for infinite circular scroll
  const loopItems=[...items,...items,...items];
  const listRef=useRef<HTMLDivElement>(null);
  const touchY=useRef(0),baseTy=useRef(0),curTy=useRef(0);
  const lastY=useRef(0),lastT=useRef(0),vel=useRef(0);
  const rafId=useRef(0);

  const toTy=(idx:number)=>HALF*H-idx*H;
  const tyToIdx=(ty:number)=>Math.round((HALF*H-ty)/H);

  // Silently jump to the equivalent position in the middle copy
  const recenter=()=>{
    if(!listRef.current) return;
    const i=tyToIdx(curTy.current);
    const realIdx=((i%N)+N)%N;
    const midI=N+realIdx;
    const ty=toTy(midI);
    curTy.current=ty;
    listRef.current.style.transition='none';
    listRef.current.style.transform=`translateY(${ty}px)`;
  };

  const raw=(ty:number)=>{
    if(!listRef.current) return;
    listRef.current.style.transition='none';
    listRef.current.style.transform=`translateY(${ty}px)`;
    curTy.current=ty;
  };
  const snapTo=(ty:number)=>{
    cancelAnimationFrame(rafId.current);
    const i=tyToIdx(ty);
    const dest=toTy(i);
    if(!listRef.current) return;
    listRef.current.style.transition='transform 0.18s cubic-bezier(0.33,1,0.68,1)';
    listRef.current.style.transform=`translateY(${dest}px)`;
    curTy.current=dest;
    const realIdx=((i%N)+N)%N;
    const newValue=items[realIdx];
    if(newValue!==value) onChange(newValue);
    setTimeout(recenter,220);
  };
  const startMomentum=(v0:number)=>{
    cancelAnimationFrame(rafId.current);
    let v=v0,prev=performance.now();
    const tick=(now:number)=>{
      const dt=Math.min(now-prev,32);prev=now;
      v*=Math.exp(-dt/220);
      const next=curTy.current+v*dt;
      if(Math.abs(v)<0.04){snapTo(curTy.current);return;}
      raw(next);
      rafId.current=requestAnimationFrame(tick);
    };
    rafId.current=requestAnimationFrame(tick);
  };
  useEffect(()=>{
    const i=items.indexOf(value);
    if(i>=0){cancelAnimationFrame(rafId.current);
      const ty=toTy(N+i);
      if(listRef.current){listRef.current.style.transition='transform 0.22s cubic-bezier(0.33,1,0.68,1)';listRef.current.style.transform=`translateY(${ty}px)`;curTy.current=ty;}}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[value]);
  useEffect(()=>{
    const i=items.indexOf(value);
    const ty=toTy(N+(i>=0?i:0));
    curTy.current=ty;if(listRef.current) listRef.current.style.transform=`translateY(${ty}px)`;
    return ()=>cancelAnimationFrame(rafId.current);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  return(
    <div style={{height:SHOW*H,overflow:'hidden',position:'relative',width:52,touchAction:'none',userSelect:'none'}}
      onTouchStart={e=>{
        cancelAnimationFrame(rafId.current);
        recenter();
        const y=e.touches[0].clientY;
        touchY.current=y;baseTy.current=curTy.current;
        lastY.current=y;lastT.current=performance.now();vel.current=0;
      }}
      onTouchMove={e=>{
        e.preventDefault();
        const y=e.touches[0].clientY,now=performance.now(),dt=now-lastT.current;
        if(dt>0) vel.current=(y-lastY.current)/dt;
        lastY.current=y;lastT.current=now;
        raw(baseTy.current+(y-touchY.current));
      }}
      onTouchEnd={()=>{Math.abs(vel.current)>0.2?startMomentum(vel.current):snapTo(curTy.current);}}>
      <div style={{position:'absolute',top:HALF*H,height:H,left:0,right:0,
        borderTop:'1.5px solid #E5E7EB',borderBottom:'1.5px solid #E5E7EB',
        background:'rgba(0,0,0,0.02)',borderRadius:8,pointerEvents:'none',zIndex:1}}/>
      <div style={{position:'absolute',inset:0,pointerEvents:'none',zIndex:2,
        background:`linear-gradient(to bottom,#fff 0%,transparent ${HALF*H}px,transparent ${(SHOW-HALF)*H}px,#fff 100%)`}}/>
      {/* 中央のハイライト行に透明なinputを重ね、ホイールのスクロール選択と同じ場所で
          直接タップ→キーボード入力もできるようにする（見た目はホイールの中央表示のまま）。
          ホイールは`items`の刻み幅（分なら5分単位）でしか選べないが、キーボード入力は
          `keyboardMax`まで1単位で自由に指定できる */}
      <input type="tel" inputMode="numeric" value={displayValue??value} onTouchStart={e=>e.stopPropagation()}
        onFocus={e=>{
          composedRef.current=0;
          setFocused(true);
          const el=e.target;
          requestAnimationFrame(()=>el.select());
        }}
        onBlur={()=>setFocused(false)}
        onChange={e=>{
          const raw=e.target.value.replace(/\D/g,'');
          let digits:string;
          if(raw.length>2){
            if(composedRef.current>=2){ digits=raw.slice(-1); composedRef.current=1; }
            else { digits=raw.slice(-2); composedRef.current=2; }
          } else {
            digits=raw;
            composedRef.current=Math.min(2,raw.length);
          }
          const n=Math.min(keyboardMax,Math.max(0,digits===''?0:parseInt(digits)));
          onChange(String(n).padStart(2,'0'));
          // 実機のWKWebViewはヘッドレスChromeと違い、プログラムでvalueを書き換えた後も
          // カーソルが末尾に自動で移動しないことがあるため、毎回明示的に末尾へ固定する
          // （固定しないと、次の1文字が末尾ではなく古いカーソル位置に挿入され、桁の組み立てが崩れる）
          const el=e.target;
          requestAnimationFrame(()=>el.setSelectionRange(el.value.length,el.value.length));
        }}
        style={{position:'absolute',top:HALF*H,height:H,left:0,right:0,zIndex:3,
          background:'transparent',border:'none',outline:'none',textAlign:'center',
          fontSize:22,fontWeight:700,color:'#1F2937',fontVariantNumeric:'tabular-nums'}}/>
      <div ref={listRef} style={{willChange:'transform'}}>
        {loopItems.map((v,i)=>(
          <div key={i} style={{height:H,display:'flex',alignItems:'center',justifyContent:'center'}}>
            <span style={{fontSize:v===value?22:16,fontWeight:v===value?700:400,
              color:v===value?'#1F2937':'#9CA3AF',fontVariantNumeric:'tabular-nums',
              transition:'font-size 0.15s,color 0.15s',
              opacity:(v===value&&focused)?0:1}}>
              {v}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── VoiceWaveform ─────────────────────────────────────────────────────────────
// 録音中の音量レベル（0〜1）をリアルタイムの棒グラフ状の波形として表示する。
// 色はcurrentColorに任せるため、呼び出し側のtext-*クラスがそのまま反映される
function VoiceWaveform({level,size='large'}:{level:number;size?:'small'|'large'}) {
  const isLarge=size==='large';
  const barWidth=isLarge?5:3, gap=isLarge?4:2, maxH=isLarge?36:16, minH=isLarge?6:4;
  // 中央のバーほど大きく振れるようにして、実際の波形らしい見た目にする
  const weights=[0.35,0.7,1,0.7,0.35];
  return (
    <div className="flex items-center justify-center" style={{gap:`${gap}px`,height:`${maxH}px`}}>
      {weights.map((w,i)=>{
        const h=Math.max(minH,Math.min(maxH,minH+level*w*(maxH-minH)));
        return <div key={i} style={{width:`${barWidth}px`,height:`${h}px`,borderRadius:`${barWidth/2}px`,background:'currentColor',transition:'height 0.08s ease-out'}}/>;
      })}
    </div>
  );
}

// ウィジェット起動のVoiceCapturePopup専用。輪っかの形がぐねぐね変形し続ける
// アニメーション（globals.cssのvoiceRingMorph）は一定速度のまま滑らかに回し続け、
// 音量(level)はスケール（transform、transitionで補間される）だけに反映する。
// animation-durationをlevel(0.08秒おきに更新)に直接連動させるとCSSアニメーションの
// タイムラインがその都度リセットされ、カクカクして見える不具合があったため分離した
function VoiceRingWaveform({level}:{level:number}) {
  // 0.25倍だと通常の発話音量ではほとんど拡大せず「反応している感じがしない」
  // というフィードバックがあったため、はっきり分かる大きさまで拡大幅を増やした
  const scale=(1+level*0.55).toFixed(3);
  return (
    <div style={{width:'56px',height:'56px',transform:`scale(${scale})`,transition:'transform 0.08s ease-out'}}>
      <div className="voiceRingBlob" style={{width:'100%',height:'100%',border:'4px solid currentColor'}}/>
    </div>
  );
}

// ── VoiceCapturePopup ─────────────────────────────────────────────────────────
// ウィジェットの「音声でタスク追加」から開かれた時専用のポップアップ。TaskModal全体を開かず、
// 録音→認識完了→「あとでやる」タスクとして直接保存、までをこのシンプルな画面だけで完結させる
function VoiceCapturePopup({isPremium,language,onProPrompt,onDone}:{isPremium:boolean;language:string;onProPrompt:()=>void;onDone:(text:string)=>void}) {
  const {tr} = useI18n();
  const [status,setStatus] = useState<'starting'|'recording'|'done'|'error'>('starting');
  const [level,setLevel] = useState(0);
  const [resultText,setResultText] = useState('');
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>|null>(null);

  useEffect(()=>{
    let cancelled=false;
    const unsubFinish=onVoiceInputFinished(text=>{
      setResultText(text);
      setStatus('done');
      if(saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current=setTimeout(()=>doneRef.current(text),2000);
    });
    const unsubLevel=onVoiceLevelUpdate(setLevel);
    (async()=>{
      if(!isPremium){ onProPrompt(); doneRef.current(''); return; }
      const granted=await ensureVoiceInputPermission();
      if(cancelled) return;
      if(!granted){ setStatus('error'); setTimeout(()=>doneRef.current(''),1200); return; }
      try{
        await startVoiceInput(language);
        if(!cancelled) setStatus('recording');
      }catch{
        if(!cancelled){ setStatus('error'); setTimeout(()=>doneRef.current(''),1200); }
      }
    })();
    return ()=>{
      cancelled=true; unsubFinish(); unsubLevel(); stopVoiceInput();
      if(saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  // 認識結果が気に入らない時、閉じずにその場で再録音を始める（2秒の自動保存はキャンセルする）
  const retry = async () => {
    if(saveTimerRef.current) clearTimeout(saveTimerRef.current);
    setResultText(''); setLevel(0); setStatus('starting');
    try{
      await startVoiceInput(language);
      setStatus('recording');
    }catch{
      setStatus('error'); setTimeout(()=>doneRef.current(''),1200);
    }
  };

  return (
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center px-8" onClick={()=>onDone('')}>
      <div className="bg-white rounded-3xl px-6 py-8 w-full max-w-xs flex flex-col items-center gap-4" onClick={e=>e.stopPropagation()}>
        <div className={`w-20 h-20 rounded-full flex items-center justify-center transition-colors ${status==='recording'?'bg-[var(--c-primary)]/10 text-[var(--c-primary)]':status==='error'?'bg-red-50 text-[#D97A7A]':'bg-gray-100 text-gray-400'}`}>
          {status==='recording'?<VoiceRingWaveform level={level}/>:<AppIcons.mic size={32}/>}
        </div>
        <p className="text-base font-semibold text-gray-800 text-center leading-relaxed">
          {status==='starting'?tr('voiceInputStarting'):
           status==='recording'?tr('voiceInputRecordingLabel'):
           status==='error'?tr('voiceInputPermissionDenied'):
           resultText.trim()||tr('voiceInputNoSpeech')}
        </p>
        {status==='done'?(
          <button onClick={retry} className="flex items-center gap-1.5 text-xs font-semibold text-[var(--c-primary)] bg-[var(--c-primary)]/10 rounded-full px-4 py-2 mt-1 active:bg-[var(--c-primary)]/20">
            <AppIcons.repeat size={14}/>{tr('voiceInputRetry')}
          </button>
        ):status!=='error'&&(
          <button onClick={()=>onDone('')} className="text-xs text-gray-400 mt-1">{tr('cancelButton')}</button>
        )}
      </div>
    </div>
  );
}

// ── TaskModal ─────────────────────────────────────────────────────────────────

function TaskModal({task,currentDate,prefillTime,prefillCategory,openIconSheet:initIconSheet,onSave,onUpdate,onRequestRecurringSave,onDelete,onClose,onBulkInput,globalTags,customTabs,notificationsEnabled,onEnableNotifications,isPremium=true,onOpenTagSettings,onOpenPro,atLocationLimit=false,suppressAutoFocus=false,focusNameSignal,fillTestNameSignal,docked=false,editPanel=false,onRequestLocationPermission}:{
  task:Task|null; currentDate:string; prefillTime?:string; prefillCategory?:string; openIconSheet?:boolean;
  onSave:(tasks:Omit<Task,'id'>[])=>void; onUpdate?:(data:Omit<Task,'id'>)=>void;
  // 繰り返しタスクの既存インスタンスを編集して「完了」を押した時に呼ばれる。
  // この時点ではまだ保存せず、呼び出し元（App）が「この予定のみ／すべての予定」の
  // 確認ポップアップを表示してから実際の保存を行う
  onRequestRecurringSave?:(data:Omit<Task,'id'>)=>void;
  onDelete?:(scope:'one'|'all')=>void; onClose:()=>void; onBulkInput?:()=>void;
  isPremium?:boolean;
  // バックグラウンド位置情報（場所で通知）のリクエスト。Appが提供するrequestLocationWithDisclosureを
  // 渡す想定。渡されなければensureGeofencePermissionを直接呼ぶ（事前説明無しのフォールバック）
  onRequestLocationPermission?:(source:string)=>Promise<boolean>;
  globalTags:TagDef[]; customTabs:CustomTab[];
  notificationsEnabled?:boolean; onEnableNotifications?:()=>void;
  onOpenTagSettings?:()=>void;
  // PROゲートシートの「PROプランを見る」ボタン用。モーダルを閉じてから設定→PRO画面を開く
  onOpenPro?:()=>void;
  atLocationLimit?:boolean;
  // PC版右パネルの「あとでやる」タブ下半分に、ポップアップではなくインライン常設フォームとして
  // ドッキング表示する時にtrue。背景の暗転・fixed配置・×での閉じる操作を持たず、保存後は
  // 呼び出し元がkeyを変えて再マウントすることでフォームをリセットする想定（TaskModal自身は
  // 保存後に閉じたり自分でリセットしたりしない）
  docked?:boolean;
  // 既存タスクをPC版で編集する時、中央ポップアップの代わりに画面右端から480pxでスライドインする
  // 専用パネルとして表示する時にtrue。docked（常設の新規追加フォーム）とは別物——背景の暗転・
  // ×での閉じる操作を持つ（任意のタイミングで開閉される前提のため）
  editPanel?:boolean;
  // タスク名入力欄の自動フォーカスを抑止する（プロダクトツアーで、あとで入力ステップに来るまで
  // キーボードを出したくないため）。focusNameSignalが変化した時点で改めてフォーカスする
  suppressAutoFocus?:boolean;
  focusNameSignal?:number;
  // プロダクトツアーでタスク名を入力せず「次へ」を押した場合、この値が変化した時点で
  // 名前が空ならプレースホルダー名を入れる（保存ボタンがdisabledのままにならないようにする）
  fillTestNameSignal?:number;
}) {
  const { tr, language } = useI18n();
  const initMode=():TaskMode=>{
    if(!task) return prefillTime?'scheduled':'later';
    if(task.allDay) return 'allday';
    if(task.recurrence) return 'recurring';
    if(task.isLater) return 'later';
    return 'scheduled';
  };

  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(()=>{
    // 編集時（既存タスクを開いた時）は他の項目を触りたいことが多く、意図せずキーボードが
    // 出ると邪魔になるため、新規作成時のみ自動フォーカスする
    if(!suppressAutoFocus&&!task) nameInputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const focusNameBaseline = useRef(focusNameSignal);
  useEffect(()=>{
    if(focusNameSignal!==undefined && focusNameSignal!==focusNameBaseline.current){
      focusNameBaseline.current = focusNameSignal;
      nameInputRef.current?.focus();
    }
  },[focusNameSignal]);

  const [mode,setMode]        = useState<TaskMode>(initMode());
  // 終日トグルで一時的にallDayへ切り替わる前のモード（「あとで」「時間指定」「繰り返し」）を
  // 覚えておく。終日を解除した時にscheduledへ決め打ちで戻すと、繰り返しを選んでいた場合に
  // その設定ごと失われてしまうため、トグルのたびにここへ退避・復元する
  const prevModeRef = useRef<TaskMode>(mode==='allday'?'scheduled':mode);
  useEffect(()=>{ if(mode!=='allday') prevModeRef.current=mode; },[mode]);
  const [name,setName]        = useState(task?.name??'');
  const fillTestNameBaseline = useRef(fillTestNameSignal);
  useEffect(()=>{
    if(fillTestNameSignal!==undefined && fillTestNameSignal!==fillTestNameBaseline.current){
      fillTestNameBaseline.current = fillTestNameSignal;
      setName(n=>n.trim()?n:tr('tourDefaultTaskName'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[fillTestNameSignal]);
  const [startTime,setST]     = useState(task?.startTime??prefillTime??nowStr());
  const [duration,setDur]     = useState(task?.duration??0);
  const [memo,setMemo]        = useState(task?.memo??'');
  const [icon,setIcon]        = useState(()=>{
    const k=task?.icon??'';
    return ICON_OPTIONS.some(o=>o.key===k)?k:'task';
  });
  const [color,setColor]      = useState(task?.color??'');
  const [iconSheetOpen,setIconSheetOpen] = useState(initIconSheet??false);
  const [autoIcon,setAutoIcon] = useState(task===null || !task?.icon || task.icon==='task');
  const [recentIcons,setRecentIcons] = useState<string[]>(()=>{
    if(typeof window==='undefined') return [];
    try{return JSON.parse(localStorage.getItem('tl-recent-icons')||'[]');}catch{return [];}
  });
  const [iconQuery,setIconQuery] = useState('');
  const pickIcon=(opt:{key:string;label:string;labelEn:string;labelEs:string;labelPt:string;labelVi:string;labelTh:string;labelId:string;labelKo:string;labelZhTw:string;pro?:boolean})=>{
    if(opt.pro&&!isPremium){ setModalProPrompt(tr('proFeatureIconUse').replace('{name}',()=>language==='ja'?opt.label:language==='ko'?opt.labelKo:language==='zh-TW'?opt.labelZhTw:language==='es'?opt.labelEs:language==='pt'?opt.labelPt:language==='vi'?opt.labelVi:language==='th'?opt.labelTh:language==='id'?opt.labelId:opt.labelEn)); return; }
    setIcon(opt.key);
    setRecentIcons(prev=>{
      const next=[opt.key,...prev.filter(k=>k!==opt.key)].slice(0,5);
      try{localStorage.setItem('tl-recent-icons',JSON.stringify(next));}catch{}
      return next;
    });
  };
  const renderIconBtn=(opt:{key:string;label:string;labelEn:string;labelEs:string;labelPt:string;labelVi:string;labelTh:string;labelId:string;labelKo:string;labelZhTw:string;pro?:boolean})=>{
    const Ic=getTaskIcon(opt.key);
    const sel=icon===opt.key;
    const locked=!!opt.pro&&!isPremium;
    return (
      <button key={opt.key} onClick={()=>pickIcon(opt)}
        className={`relative flex flex-col items-center gap-1.5 py-3 rounded-2xl ${sel?'':'bg-gray-50'}`}
        style={sel?{background:color||'var(--c-primary)'}:undefined}>
        <Ic size={22} className={sel?'text-white':locked?'text-gray-300':'text-gray-700'}/>
        {locked&&<AppIcons.lock size={10} className="absolute top-1.5 right-1.5 text-gray-300"/>}
      </button>
    );
  };
  const [recur,setRecur]      = useState<'daily'|'weekly'|'monthly'|'yearly'|'custom'>(
    task?.recurrence==='weekly'?'weekly':
    task?.recurrence==='monthly'?'monthly':
    task?.recurrence==='yearly'?'yearly':
    task?.recurrence==='custom'?'custom':'daily'
  );
  const initCR=():CustomRec=>{
    if(task?.customRec) return task.customRec;
    const d=new Date(currentDate+'T12:00:00');
    return {frequency:'week',interval:1,weekdays:[d.getDay()],monthlyType:'date',
      dayOfMonth:d.getDate(),weekNumber:Math.min(4,Math.ceil(d.getDate()/7)),weekday:d.getDay(),
      yearMonth:d.getMonth()+1,yearDay:d.getDate(),endType:'never',endCount:10,
      endDate:shiftMonthBy(currentDate,3)};
  };
  const [customRec,setCustomRec] = useState<CustomRec>(initCR);
  const setCR=<K extends keyof CustomRec>(k:K,v:CustomRec[K])=>setCustomRec(r=>({...r,[k]:v}));
  const [category,setCategory]   = useState<string|null>(task?.category??prefillCategory??null);
  const [custDurOpen,setCDurOpen] = useState(false);
  const [custDurMin,setCDurMin]  = useState(duration>0&&!DUR_OPTS.find(o=>o.v===duration)?duration:90);
  const [notifications,setNotifs]  = useState<number[]>(task?.notifications??((!task||task.isLater)?[0]:[]));
  const [deadlineDate,setDeadlineDate] = useState(task?.deadlineAt?task.deadlineAt.slice(0,10):'');
  const [deadlineTime,setDeadlineTime] = useState(task?.deadlineAt?task.deadlineAt.slice(11,16):'18:00');
  const [deadlineNotify,setDeadlineNotify] = useState<DeadlineNotifyOpt>(task?.deadlineNotify??'dayBefore');
  const [deadlineOpen,setDeadlineOpen] = useState(false);
  const [followUpEnabled,setFollowUpEnabled] = useState(task?.followUpEnabled??false);
  const [followUpNote,setFollowUpNote] = useState(task?.followUpNote??'');
  const [followUpDays,setFollowUpDays] = useState<1|3|7>(task?.followUpDays??3);
  const [followUpCustomDate,setFollowUpCustomDate] = useState(task?.followUpCustomDate?task.followUpCustomDate.slice(0,10):'');
  const [followUpCustomOpen,setFollowUpCustomOpen] = useState(!!task?.followUpCustomDate);
  // 経過確認フォローアップは「あとでやる」限定で始めたが、時間指定タスクにも付けられるようにした
  // （完了タイミングが読めない繰り返しタスクは対象外のまま）
  const followUpModeOk = mode==='later'||mode==='scheduled';
  const [locationNotify,setLocationNotify] = useState(task?.locationNotify??false);
  const [taskLocation,setTaskLocation] = useState(task?.location??null);
  // 場所通知を設定した後に位置情報/通知の許可を取り消された場合に気づけるよう、
  // モーダルを開くたびに現在の許可状態を確認する（ShopLocationPanelと同じパターン）
  const [taskLocPermStatus,setTaskLocPermStatus] = useState<{location:string;notifications:string}|null>(null);
  useEffect(()=>{ if(locationNotify) checkGeofencePermissions().then(setTaskLocPermStatus); },[locationNotify]);
  const [locError,setLocError] = useState<string|null>(null);
  const [address,setAddress] = useState(task?.address??'');
  const [addressOpen,setAddressOpen] = useState(false);
  const [addressMapMode,setAddressMapMode] = useState(false);
  const [addressMapCenter,setAddressMapCenter] = useState<{lat:number;lng:number}|null>(null);
  const [addressLocating,setAddressLocating] = useState(false);
  const [modalProPrompt,setModalProPrompt] = useState<string|null>(null);
  const [voiceState,setVoiceState] = useState<'idle'|'recording'|'processing'>('idle');
  const [voiceError,setVoiceError] = useState<string|null>(null);
  const [voiceLevel,setVoiceLevel] = useState(0);
  const toggleVoiceInput = async () => {
    if(!isPremium){ setModalProPrompt(tr('proFeatureVoiceInput')); return; }
    if(voiceState==='recording'){
      // 無音を待たずに早めに切り上げる手動停止。実際のテキストはonVoiceInputFinished経由で届く
      setVoiceState('processing');
      stopVoiceInput();
      return;
    }
    setVoiceError(null);
    const granted = await ensureVoiceInputPermission();
    if(!granted){ setVoiceError(tr('voiceInputPermissionDenied')); return; }
    try {
      await startVoiceInput(language);
      setVoiceState('recording');
    } catch {
      setVoiceError(tr('voiceInputPermissionDenied'));
    }
  };
  const autoIconRef = useRef(autoIcon);
  autoIconRef.current = autoIcon;
  const voiceStateRef = useRef(voiceState);
  voiceStateRef.current = voiceState;
  useEffect(()=>{
    // 無音検知の自動終了・手動停止どちらでも一度だけ呼ばれる（recognitionFinished）
    const unsub = onVoiceInputFinished(text=>{
      if(text.trim()){
        setName(n=>{const v=n.trim()?`${n} ${text}`:text; if(autoIconRef.current)setIcon(defaultIconKey(v)); return v;});
      }
      setVoiceState('idle');
    });
    return ()=>{ unsub(); if(voiceStateRef.current!=='idle') stopVoiceInput(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{
    // 録音中の波形表示用（0〜1）。録音していない間は呼ばれず、finishRecognition側で0にリセットされる
    const unsub = onVoiceLevelUpdate(setVoiceLevel);
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const modalSwX=useRef(0), modalSwY=useRef(0);
  const modeOrder:TaskMode[]=['later','scheduled','recurring','allday'];
  const onModalSwipe=(e:React.TouchEvent)=>{
    const dx=e.changedTouches[0].clientX-modalSwX.current;
    const dy=Math.abs(e.changedTouches[0].clientY-modalSwY.current);
    if(Math.abs(dx)>60&&Math.abs(dx)>dy){
      const idx=modeOrder.indexOf(mode);
      if(dx<0&&idx<modeOrder.length-1) setMode(modeOrder[idx+1]);
      else if(dx>0&&idx>0) setMode(modeOrder[idx-1]);
    }
  };
  const [incompleteRem,setIncRem]  = useState(task?.incompleteReminder??false);
  const [custNotifOpen,setCNOpen]  = useState(false);
  const [custNotifMin,setCNMin]    = useState(60);
  const [pinned,setPinned]    = useState(task?.pinned??false);
  const [noComplete,setNoComplete] = useState(task?.noComplete??false);
  const [tags,setTags]        = useState<string[]>(task?.tags??[]);
  const [taskDate,setTaskDate]= useState(task?.date??currentDate);
  const [dateOpen,setDateOpen]= useState(false);
  const [timeOpen,setTimeOpen]= useState(false);
  const [timePickerOpen,setTPOpen]= useState(false);
  const [alertOpen,setAlertOpen]= useState(false);
  const [tagOpen,setTagOpen]   = useState(false);
  const [subtasksOpen,setSubtasksOpen] = useState(false);
  const [subtaskInput,setSubtaskInput] = useState('');
  const [subtasks,setSubtasks] = useState<{id:string;name:string;completed:boolean}[]>(task?.subtasks??[]);
  const [calVm,setCalVm]      = useState(()=>{
    const d=new Date((task?.date??currentDate)+'T12:00:00');
    return {year:d.getFullYear(),month:d.getMonth()};
  });
  const [deadlineCalVm,setDeadlineCalVm] = useState(()=>{
    const d=new Date((deadlineDate||currentDate)+'T12:00:00');
    return {year:d.getFullYear(),month:d.getMonth()};
  });
  const computedEnd = (startTime&&duration>0) ? fromMin(toMin(startTime)+duration) : null;

  // ── Auto-save (edit mode only) ─────────────────────────────────────────────
  const autoSaveTimer   = useRef<ReturnType<typeof setTimeout>|null>(null);
  const savedTimer      = useRef<ReturnType<typeof setTimeout>|null>(null);
  const lastSavedRef    = useRef('');
  const pendingDataRef  = useRef<Omit<Task,'id'>|null>(null);
  const isFirstRender   = useRef(true);
  const [saveStatus, setSaveStatus] = useState<'idle'|'saving'|'saved'|'error'>('idle');
  const [saveFading, setSaveFading] = useState(false);

  const buildData = (): Omit<Task,'id'> => ({
    name:name.trim(), startTime:(mode==='later'||mode==='allday')?null:(startTime||null), duration:mode==='allday'?0:duration, memo, icon,
    color:color||undefined, completed:task?.completed??false,
    date:(mode==='scheduled'||mode==='allday')?taskDate:(task?.date??currentDate),
    isLater:mode==='later', allDay:mode==='allday'||undefined,
    laterSince:mode==='later'?(task?.isLater?(task?.laterSince??new Date().toISOString()):new Date().toISOString()):undefined,
    recurrence:mode==='recurring'?recur:null,
    customRec:mode==='recurring'&&recur==='custom'?customRec:undefined,
    notifications:(mode!=='later'&&mode!=='allday')?notifications:undefined,
    incompleteReminder:(mode!=='later'&&mode!=='allday')?incompleteRem:false,
    category:category??undefined, pinned, tags,
    subtasks:subtasks.length>0?subtasks:undefined,
    deadlineAt:(mode!=='recurring'&&deadlineDate)?`${deadlineDate}T${deadlineTime||'18:00'}`:undefined,
    deadlineNotify:(mode!=='recurring'&&deadlineDate)?deadlineNotify:undefined,
    locationNotify:locationNotify&&!!taskLocation,
    location:taskLocation??undefined,
    seriesId:task?.seriesId,
    address:address.trim()||undefined,
    noComplete:mode!=='later'?noComplete:false,
    followUpEnabled:followUpModeOk?followUpEnabled:false,
    followUpNote:(followUpModeOk&&followUpEnabled)?(followUpNote.trim()||undefined):undefined,
    followUpDays:(followUpModeOk&&followUpEnabled&&!followUpCustomDate)?followUpDays:undefined,
    followUpCustomDate:(followUpModeOk&&followUpEnabled&&followUpCustomDate)?followUpCustomDate:undefined,
  });

  // 編集開始時点のスナップショット。繰り返しタスクで「完了」を押した時、何も変更していなければ
  // 「この日だけ/すべて」の確認を出さずそのまま閉じるために比較する
  const initialDataStrRef = useRef<string|null>(null);
  if(initialDataStrRef.current===null) initialDataStrRef.current = JSON.stringify(buildData());
  const recurringDataChanged = !!task?.recurrence && JSON.stringify(buildData())!==initialDataStrRef.current;

  const doSave = (data: Omit<Task,'id'>) => {
    if(!onUpdate) return;
    const str = JSON.stringify(data);
    if(str===lastSavedRef.current){setSaveStatus('idle');return;}
    lastSavedRef.current = str;
    try {
      onUpdate(data);
      setSaveStatus('saved'); setSaveFading(false);
      if(savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(()=>{
        setSaveFading(true);
        savedTimer.current = setTimeout(()=>{setSaveStatus('idle');setSaveFading(false);},300);
      },1000);
    } catch { setSaveStatus('error'); }
  };

  useEffect(()=>{
    if(!task||!onUpdate) return;
    pendingDataRef.current = buildData();
    if(isFirstRender.current){isFirstRender.current=false;return;}
    if(autoSaveTimer.current) clearTimeout(autoSaveTimer.current);
    setSaveStatus('saving');
    autoSaveTimer.current = setTimeout(()=>{
      if(pendingDataRef.current) doSave(pendingDataRef.current);
    },400);
    return ()=>{if(autoSaveTimer.current) clearTimeout(autoSaveTimer.current);};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[name,taskDate,startTime,duration,mode,recur,customRec,tags,subtasks,memo,category,notifications,incompleteRem,icon,color,deadlineDate,deadlineTime,deadlineNotify,locationNotify,taskLocation,address,noComplete,followUpEnabled,followUpNote,followUpDays,followUpCustomDate]);

  const flushAndClose = () => {
    if(autoSaveTimer.current){
      clearTimeout(autoSaveTimer.current); autoSaveTimer.current=null;
      if(pendingDataRef.current){
        const str=JSON.stringify(pendingDataRef.current);
        if(str!==lastSavedRef.current&&onUpdate){onUpdate(pendingDataRef.current);lastSavedRef.current=str;}
      }
    }
    onClose();
  };
  // ──────────────────────────────────────────────────────────────────────────

  const calDays = useMemo(()=>{
    const {year,month}=calVm;
    const first=new Date(year,month,1).getDay();
    const total=new Date(year,month+1,0).getDate();
    const arr:(string|null)[]=Array(first).fill(null);
    for(let d=1;d<=total;d++) arr.push(dateToStr(new Date(year,month,d)));
    return arr;
  },[calVm]);

  // 締切日カレンダー。ネイティブ<input type="date">はブラウザ/端末のシステム言語で
  // 表示され、アプリ内の言語設定（STRINGS/tr()）が一切効かない不具合があったため、
  // 上のcalDays（時間指定タスクの日付選択）と同じ自前描画カレンダーに差し替えた
  const deadlineCalDays = useMemo(()=>{
    const {year,month}=deadlineCalVm;
    const first=new Date(year,month,1).getDay();
    const total=new Date(year,month+1,0).getDate();
    const arr:(string|null)[]=Array(first).fill(null);
    for(let d=1;d<=total;d++) arr.push(dateToStr(new Date(year,month,d)));
    return arr;
  },[deadlineCalVm]);

  const taskDateLabel=()=>{
    const today=todayStr();
    const dt=new Date(taskDate+'T12:00:00');
    const m=dt.getMonth()+1, d=dt.getDate(), dow=DAY_NAMES[dt.getDay()];
    if(language==='en') return `${taskDate===today?'Today, ':''}${MONTH_NAMES_EN[dt.getMonth()].slice(0,3)} ${d} (${DAY_NAMES_EN[dt.getDay()]})`;
    if(language==='ko') return `${taskDate===today?'오늘 ':''}${m}월 ${d}일 (${DAY_NAMES_KO[dt.getDay()]})`;
    if(language==='zh-TW') return `${taskDate===today?'今天 ':''}${m}月${d}日（週${DAY_NAMES_ZH_TW[dt.getDay()]}）`;
    if(language==='es') return `${taskDate===today?'Hoy, ':''}${d} de ${MONTH_NAMES_ES[dt.getMonth()]} (${DAY_NAMES_ES[dt.getDay()]})`;
    if(language==='pt') return `${taskDate===today?'Hoje, ':''}${d} de ${MONTH_NAMES_PT[dt.getMonth()]} (${DAY_NAMES_PT[dt.getDay()]})`;
    if(language==='vi') return `${taskDate===today?'Hôm nay, ':''}${d} tháng ${m} (${DAY_NAMES_VI[dt.getDay()]})`;
    if(language==='th') return `${taskDate===today?'วันนี้ ':''}${d} ${MONTH_NAMES_TH[dt.getMonth()]} (${DAY_NAMES_TH[dt.getDay()]})`;
    if(language==='id') return `${taskDate===today?'Hari ini, ':''}${d} ${MONTH_NAMES_ID[dt.getMonth()]} (${DAY_NAMES_ID[dt.getDay()]})`;
    return `${taskDate===today?'今日 ':''}${m}月${d}日（${dow}）`;
  };

  const toggleNotif=(v:number)=>setNotifs(prev=>prev.includes(v)?prev.filter(x=>x!==v):[...prev,v].sort((a,b)=>a-b));
  const addCustNotif=()=>{
    if(custNotifMin>0&&!notifications.includes(custNotifMin)){
      setNotifs(prev=>[...prev,custNotifMin].sort((a,b)=>a-b));
    }
    setCNOpen(false);
  };

  const toggleTag=(name:string)=>setTags(prev=>prev.includes(name)?prev.filter(x=>x!==name):[...prev,name]);

  // 新規作成、または既存の非繰り返しタスクを編集して「繰り返し」に切り替えた場合に
  // 真になる。どちらも「このタイミングで新しい繰り返しシリーズを始める」という点で
  // 同じ扱いにできるため、save()内の分岐・seriesIdの発行を1つの条件にまとめている
  const becomingRecurring = mode==='recurring' && !task?.recurrence;
  const savedOnceRef=useRef(false);
  const save=()=>{
    if(!name.trim()) return;
    if(savedOnceRef.current) return;
    savedOnceRef.current=true;
    const dur=duration;
    // 新規の繰り返しシリーズ（新規作成・既存タスクを繰り返しに切り替えた場合の両方）には、
    // 生成する全インスタンス共通のseriesIdを1つだけ発行する（baseに含めてspreadすれば
    // 各インスタンスに自動的に引き継がれる）。既に繰り返しだったタスクの編集
    // （recConfirm経由、save()は呼ばれない）ではtaskが持つseriesIdをそのまま維持する
    const seriesId=becomingRecurring?uid():task?.seriesId;
    // 既存タスクを繰り返しに切り替えた場合は、現在タイムラインに表示中の日付ではなく
    // そのタスク自身の日付を起点にインスタンスを生成する（新規作成時はtask?.dateが
    // 無いため従来通りcurrentDateにフォールバックする）
    const genBaseDate = task?.date ?? currentDate;
    const base:Omit<Task,'id'>={
      name:name.trim(),
      startTime:(mode==='later'||mode==='allday')?null:(startTime||null),
      duration:mode==='allday'?0:dur,
      memo,
      icon:icon,
      color:color||undefined,
      completed:task?.completed??false,
      date:(mode==='scheduled'||mode==='allday')?taskDate:(task?.date??currentDate),
      isLater:mode==='later',
      allDay:mode==='allday'||undefined,
      recurrence:mode==='recurring'?recur:null,
      customRec:mode==='recurring'&&recur==='custom'?customRec:undefined,
      notifications:(mode!=='later'&&mode!=='allday')?notifications:undefined,
      incompleteReminder:(mode!=='later'&&mode!=='allday')?incompleteRem:false,
      category:category??undefined,
      pinned,
      tags,
      subtasks:subtasks.length>0?subtasks:undefined,
      deadlineAt:(mode!=='recurring'&&deadlineDate)?`${deadlineDate}T${deadlineTime||'18:00'}`:undefined,
      deadlineNotify:(mode!=='recurring'&&deadlineDate)?deadlineNotify:undefined,
      locationNotify:locationNotify&&!!taskLocation,
      location:taskLocation??undefined,
      address:address.trim()||undefined,
      seriesId,
      noComplete:mode!=='later'?noComplete:false,
      followUpEnabled:followUpModeOk?followUpEnabled:false,
      followUpNote:(followUpModeOk&&followUpEnabled)?(followUpNote.trim()||undefined):undefined,
      followUpDays:(followUpModeOk&&followUpEnabled&&!followUpCustomDate)?followUpDays:undefined,
      followUpCustomDate:(followUpModeOk&&followUpEnabled&&followUpCustomDate)?followUpCustomDate:undefined,
    };
    if(becomingRecurring){
      const instances:Omit<Task,'id'>[]=[];
      if(recur==='daily'){
        for(let i=0;i<14;i++) instances.push({...base,date:shiftDate(genBaseDate,i)});
      } else if(recur==='weekly'){
        for(let i=0;i<8;i++) instances.push({...base,date:shiftDate(genBaseDate,i*7)});
      } else if(recur==='monthly'){
        for(let i=0;i<12;i++) instances.push({...base,date:shiftMonthBy(genBaseDate,i)});
      } else if(recur==='yearly'){
        for(let i=0;i<5;i++) instances.push({...base,date:shiftYearBy(genBaseDate,i)});
      } else if(recur==='custom'){
        if(customRec.frequency==='hour'){
          const baseMin=base.startTime?toMin(base.startTime):8*60;
          const maxN=customRec.endType==='count'?(customRec.endCount??20):24;
          for(let i=0;i<maxN;i++){
            const totalMin=baseMin+i*customRec.interval*60;
            const dayOff=Math.floor(totalMin/(24*60));
            const d=shiftDate(genBaseDate,dayOff);
            if(customRec.endType==='date'&&customRec.endDate&&d>customRec.endDate) break;
            instances.push({...base,date:d,startTime:fromMin(totalMin%(24*60))});
          }
        } else {
          generateCustomDates(genBaseDate,customRec).forEach(d=>instances.push({...base,date:d}));
        }
      }
      if(!task&&(notificationsEnabled===false)){
        const ok=window.confirm(tr('taskNotifOffConfirm'));
        if(ok) onEnableNotifications?.();
      }
      onSave(instances);
    } else {
      if(!task&&(mode==='scheduled'||mode==='recurring')&&(notificationsEnabled===false)){
        const ok=window.confirm(tr('taskNotifOffConfirm'));
        if(ok) onEnableNotifications?.();
      }
      onSave([base]);
    }
  };

  const [showDiscard,setShowDiscard] = useState(false);
  const [tagNavConfirm,setTagNavConfirm] = useState(false);
  const [deleteConfirm,setDeleteConfirm] = useState(false);
  const hasChanges =
    name!==(task?.name??'') ||
    duration!==(task?.duration??0) ||
    memo!==(task?.memo??'') ||
    tags.length!==(task?.tags??[]).length ||
    tags.some((t,i)=>t!==(task?.tags??[])[i]) ||
    subtasks.length!==(task?.subtasks??[]).length ||
    locationNotify!==(task?.locationNotify??false);

  const handleClose=()=>{
    // 既存タスクを編集中に「繰り返し」へ切り替えた直後に×で閉じた場合、通常の
    // flushAndClose（単一フィールドの自動保存）だとシリーズが生成されずrecurrenceだけ
    // 付いた1件のタスクになってしまうため、save()経由でシリーズを生成させる
    if(task){ if(becomingRecurring){save();return;} flushAndClose(); }
    else if(hasChanges){setShowDiscard(true);}
    else{onClose();}
  };

  // 右パネル常設フォーム（docked）は常時画面に出ているため、タスクごとの濃い色ヘッダーは使わず
  // 常にニュートラルな背景にする（ポップアップ/editPanelは従来通りアイコン色ベースの色付きヘッダー）
  const headerBg=docked?'#F3F4F6':color?(()=>{
    const hex=color;
    const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    return `rgb(${Math.round(r*0.82)},${Math.round(g*0.82)},${Math.round(b*0.82)})`;
  })():'var(--c-primary-dark)';

  // タスクモーダルの高さ・位置はキーボードの開閉に一切反応させない方針（固定サイズ。
  // キーボードは単純にモーダルの手前に重なるだけで、モーダル自体のサイズ・スクロール量は
  // 変化しない）。vh単位は端末の実高さ基準で、iOS/Android問わずキーボード表示では
  // 変化しない（キーボードは画面に重なるだけでレイアウトビューポート自体は縮まない）ため、
  // 固定値として使って問題ない。過去にここをavailH（visualViewport、キーボードで縮む値）に
  // 連動させていたことがあったが、キーボード開閉のたびに白コンテンツの高さがガタつく・
  // キーボード手前で見た目上切れる、という不具合の原因になっていたため撤去した
  const headerRef = useRef<HTMLDivElement>(null);

  // position:fixedのモーダル内の入力欄にフォーカスすると、iOS(WebKit)が
  // 「フォーカスした要素を可視範囲に入れよう」としてdocument(body)自体を
  // スクロールしてしまうことがあり、本来固定しているはずのオレンジのヘッダー部分も
  // 含めてモーダル全体が引きずられて動いて見える不具合があった。
  // 【重要】当初「Capacitorネイティブ実行時はWKWebViewだから起きない」と誤って
  // 想定していたが、実機（App Store版アプリ）でも同様に再現することが判明した
  // （WKWebViewもSafariと同じWebKitエンジンなので、この種のviewport関連の
  // 挙動は共有される。「新しい通知APIが使えない」等の機能差とは別の話）。
  // 一度body.style.positionを'fixed'にする一般的なモーダルロック手法を試したが、
  // キーボードの開閉でSafariのツールバー表示状態が変わるタイミングと絡み、
  // vh/%ベースで高さを決めているモーダルカードの下に不自然な余白ができる
  // 回帰を引き起こしたため撤去した。window.scrollを監視して0以外になったら
  // 即座に0へ戻す対策も試したが、白コンテンツ（overflow-y-auto）を内部
  // スクロールさせた時もwindowのscrollイベントが発火し、ユーザーの正当な
  // 内部スクロールまで巻き込んで打ち消してしまっていたため撤去した。
  // html/body自体にoverflow:hiddenを掛けるロックも試したが、
  // resize:'none'（WKWebViewを常にフルスクリーンのまま維持する設定）が
  // 正しく効いている状態では、WKWebViewのネイティブscrollViewが
  // html/bodyのoverflow:hiddenに連動して無効化され、その結果**白コンテンツ
  // 自身の内部スクロール（overflow-y-auto）までタッチで動かせなくなる**という
  // 重大な副作用があったため撤去した。背景のタイムライン自体のスクロール固定は
  // mainRef側（Appコンポーネント、modal.open中にoverflowY:hidden+
  // touchAction:noneを適用する別のuseEffect）で既に独立して行っているため、
  // ここでhtml/bodyまでロックする必要は無かった。ヘッダー側のtouch-action:'pan-x'
  // と白コンテンツのoverscroll-containだけで、ヘッダーを動かす操作は発生させず・
  // 白コンテンツの内部スクロールは妨げない、という両立を狙う

  // 【実機（WKWebView）でも発生する不具合】input要素にフォーカスした瞬間、
  // iOS(WebKit)はフォーカスした要素を「可視範囲」に入れようとして、固定位置の
  // 要素はそのままに「どこを見せているか」を示すvisualViewportだけをずらす
  // （= レイアウトビューポートとvisualViewportがズレる）ことがある。position:fixed/
  // absoluteな要素はレイアウトビューポート基準で描画されるため、見た目上は
  // モーダルごと（ヘッダー含めて）ずれて「スクロールしたように」見えてしまう。
  // overflow:hidden/touch-action等のCSSだけではこのズレ自体は止められないため、
  // visualViewport.offsetTop（ズレた量）を監視し、その分だけモーダルカード全体を
  // 下方向にずらして相殺する（offsetTopが増えるとモーダルは見た目上上に消えていく
  // ので、同じ量だけ下にずらして打ち消す。符号を逆にするとズレが2倍になる不具合の
  // 実績があるので、符号を変える時は必ず実機で確認すること）。
  // 【重要】この「下にずらす」処理は当初transform:translateYで実装していたが、
  // WebKitには「祖先要素にtransformが掛かっていると子孫のoverflow-y:autoな要素が
  // タッチでスクロールできなくなる」既知の癖があり、キーボード表示中に白コンテンツが
  // スワイプで一切スクロールできなくなる不具合の原因になっていた（el.scrollTopを
  // JSで直接動かすと効く＝スクロール機構自体は正常、という切り分けで実機確認済み）。
  // transformを使わず、実レイアウトを動かすbottom/topプロパティに置き換えて
  // この癖を回避している。新しくこの位置補正ロジックを触る時は、絶対に
  // transform/translateは使わないこと（この問題が再発する）。
  //
  // これとは別に、キーボード表示中は白コンテンツ（詳細設定エリア）自体の
  // 「スクロールして見える範囲」もキーボードの上端までに制限したい（要望）。
  // カード自体のCSS宣言サイズ（h-[...]）は一切変更せず、白コンテンツの
  // max-heightだけをvisualViewport.height基準で動的に設定することで実現する
  // （＝モーダルの外枠は常に同じ・白コンテンツの「見える窓」の高さだけが
  // キーボードぶん縮む）。キーボードを閉じればmax-heightを解除し、
  // 元のflex-1（カードの残り高さいっぱい）に自然に戻る。
  // ヘッダーの実測位置(getBoundingClientRect)を毎回測ることで、上のbottom
  // 補正が効いた「実際の見た目の位置」を基準に計算するため、2つの処理が
  // ズレて競合しないよう必ず同じ関数内でまとめて計算する
  // バックドロップ（画面全体を覆う黒い半透明オーバーレイ）はカードの「背後」に
  // あり、カードと同じfixed/absoluteの祖先関係だが、カードだけを動かすと
  // カードとバックドロップの間にズレが生じる（カードが下にずれる分、本来カードに
  // 隠れているはずのバックドロップの帯がキーボードの角丸の隙間から覗いて見えて
  // しまう＝キーボード周辺に黒っぽい帯が見える不具合の原因）。バックドロップにも
  // 同じ量だけ下にずらす補正を掛けて常に一体で動くようにする。ただしバックドロップの
  // 上端も一緒に下へずれると、今度は画面の本当の上端にバックドロップで覆われない
  // 隙間ができてしまうため、普段は`inset-0`（上端0）のままにしておき、キーボード
  // 表示でズレ補正が必要な時だけ上端を大きく（-50vh、現実的などのoffsetTopの値
  // よりも十分大きい余白）引き上げてから同じ量だけ下にずらすことで、どんなズレ量
  // でも画面の本当の上端を割らない安全マージンを確保する（これもtransformではなく
  // topプロパティで行う）
  const backdropRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(docked) return;
    const vv=window.visualViewport;
    if(!vv) return;
    // 【実機検証で判明した根本原因】Keyboard.resize:'none'（キーボード黒背景対策で
    // 導入済み、変更不可）が有効な状態では、WKWebViewのvisualViewportがキーボード
    // 表示を一切反映しない（vv.height===window.innerHeight・vv.offsetTop===0の
    // まま固定）ことをSafari Web Inspectorで確認した。この状態でvv.height基準で
    // 白コンテンツのmax-heightを計算すると、キーボード分を一切差し引かない
    // 高すぎる値になり、メモ・削除ボタン等がDOM上は「はみ出していない」のに
    // 画面上ではキーボードの裏に隠れて見えなくなる（スクロール自体は正常に動作する
    // ため、タッチスクロール不可ではなく「割り当てた高さの見積りが誤っている」
    // 不具合だった）。resize:'none'下でも常に発火するCapacitor Keyboardプラグインの
    // keyboardWillShow/keyboardWillHideイベント（ネイティブ側から実際のキーボード
    // 高さが届く、resizeモードに依存しない）を使い、キーボード高さを直接差し引く。
    // 【取りこぼし不具合・修正済み】当初このuseEffect内で毎回@capacitor/keyboardを
    // 動的importしてリスナー登録していたが、タスクモーダルは開いた瞬間にタスク名欄へ
    // 自動フォーカスしキーボードがほぼ即座に開くため、動的importの解決（非同期）より
    // 先にネイティブのkeyboardWillShowが発火してしまい最初の1回を取りこぼす実機不具合
    // があった（タスク名を入力すると直って見えたのは、入力時に偶然発生する別の
    // キーボード関連イベントで初めて捕捉できていたため）。アプリ起動時に一度だけ
    // 登録する共有トラッカー（sharedKeyboardHeight、ファイル冒頭）に一本化し、
    // ここでは動的importをせずその値を直接読むだけにした（読む時点で登録済みなので
    // 取りこぼしようがない）。新しくキーボード高さが必要な箇所を追加する時も、
    // 個別に@capacitor/keyboardを動的importせず、この共有トラッカーを使うこと
    const sync=()=>{
      const cardEl=cardRef.current;
      const backdropEl=backdropRef.current;
      if(!cardEl) return;
      const isDesktopNow=window.innerWidth>=1024;
      const offset=isDesktopNow?0:vv.offsetTop;
      // transformではなくbottom/top（実レイアウト位置）を直接動かす。
      // 以前はtransform:translateYで補正していたが、WebKitには「祖先要素に
      // transformが掛かっていると子孫のoverflow-y:autoな要素がタッチで
      // スクロールできなくなる」という既知の癖があり、白コンテンツが
      // スワイプで動かせなくなる不具合の原因だった（JSでscrollTopを直接
      // 動かすと効く＝スクロール機構自体は正常、という切り分けで実機確認済み）。
      // position指定（bottom/top）はpaint専用のtransformと違い実際に
      // レイアウトし直すプロパティなので、この癖を踏まない
      cardEl.style.bottom=offset?`${-offset}px`:'';
      if(backdropEl){
        backdropEl.style.top=offset?`calc(-50vh + ${offset}px)`:'';
      }
      const contentEl=contentRef.current;
      const headerEl=headerRef.current;
      if(!contentEl||!headerEl) return;
      if(isDesktopNow){
        contentEl.style.maxHeight='';
        return;
      }
      const headerBottomOnScreen=headerEl.getBoundingClientRect().bottom-vv.offsetTop;
      // vv.heightベースの見積りとwindow.innerHeight-sharedKeyboardHeightベースの
      // 見積りの小さい方（＝より厳しい制約）を採用する。Web/開発環境等、
      // visualViewportが正しくキーボードを反映する環境ではvv.heightが効き、
      // resize:'none'下の実機ネイティブではwindow.innerHeight-sharedKeyboardHeightが効く
      const effectiveViewportBottom=Math.min(vv.height,window.innerHeight-sharedKeyboardHeight);
      const availableForContent=effectiveViewportBottom-headerBottomOnScreen;
      contentEl.style.maxHeight=availableForContent>0?`${availableForContent}px`:'';
    };
    vv.addEventListener('scroll',sync);
    vv.addEventListener('resize',sync);
    window.addEventListener('resize',sync);
    keyboardHeightListeners.add(sync);
    sync();
    const cardElAtMount=cardRef.current;
    const contentElAtMount=contentRef.current;
    const backdropElAtMount=backdropRef.current;
    return ()=>{
      vv.removeEventListener('scroll',sync);
      vv.removeEventListener('resize',sync);
      window.removeEventListener('resize',sync);
      keyboardHeightListeners.delete(sync);
      if(cardElAtMount) cardElAtMount.style.bottom='';
      if(contentElAtMount) contentElAtMount.style.maxHeight='';
      if(backdropElAtMount) backdropElAtMount.style.top='';
    };
  },[docked]);

  return (
    <div ref={docked?undefined:backdropRef} className={docked?"h-full w-full min-w-0 flex flex-col":editPanel?"fixed inset-0 z-[180] bg-black/20":"fixed inset-0 z-50 bg-black/60 lg:flex lg:items-center lg:justify-center"}
      onClick={docked?undefined:handleClose}>
      <div ref={cardRef} className={docked?"h-full w-full min-w-0 flex flex-col overflow-hidden":editPanel?"absolute right-0 top-0 bottom-0 w-full sm:w-[480px] max-w-full bg-white shadow-2xl flex flex-col overflow-hidden":"absolute bottom-0 left-0 right-0 max-w-md mx-auto h-[min(92vh,calc(100%_-_env(safe-area-inset-top)_-_12px))] flex flex-col overflow-hidden rounded-t-3xl bg-gray-50 lg:static lg:h-auto lg:max-h-[85vh]"}
        onClick={docked?undefined:(e=>e.stopPropagation())} data-tour={!task&&!docked?'modal-card':undefined}>
        {/* ── Dark header ── */}
        <div ref={headerRef} className={editPanel?"px-4 pt-4 shrink-0":"rounded-t-3xl px-4 pt-4 shrink-0"} style={{background:headerBg,touchAction:'pan-x'}}>
        <div>
          {/* Buttons row */}
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              {!docked&&<button onClick={handleClose} className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center text-white">×</button>}
              {!task&&onBulkInput&&<button onClick={onBulkInput} className={`px-3 py-1.5 text-sm font-semibold rounded-full flex items-center gap-1 ${docked?'bg-gray-100 text-gray-600':'bg-white/20 text-white'}`}>{tr('taskModalBulkInput')}<AppIcons.caretRight size={12}/></button>}
            </div>
            <div className="flex items-center gap-3">
              {task ? (
                <>
                  {saveStatus!=='idle'&&(
                    <span style={{transition:'opacity 0.3s',opacity:saveFading?0:1}}
                      className={`text-xs ${saveStatus==='error'?'text-[#D97A7A]':saveStatus==='saved'?'text-white/80':'text-white/50'}`}>
                      {saveStatus==='saving'?tr('taskModalSaving'):saveStatus==='saved'?tr('taskModalSaved'):tr('taskModalSaveFailed')}
                    </span>
                  )}
                  <button onClick={becomingRecurring?save:(recurringDataChanged?()=>onRequestRecurringSave?.(buildData()):flushAndClose)}
                    className="px-4 py-1.5 text-sm font-semibold rounded-full bg-white/90 text-gray-800">{tr('taskModalDone')}</button>
                </>
              ) : (
                <button onClick={save} disabled={!name.trim()} data-tour={!task&&!docked?'save-button':undefined}
                  className={`px-4 py-1.5 text-sm font-semibold rounded-full transition-colors ${docked?(name.trim()?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-300 cursor-not-allowed'):(name.trim()?'bg-white/90 text-gray-800':'bg-white/20 text-white/40 cursor-not-allowed')}`}>{tr('taskModalSave')}</button>
              )}
            </div>
          </div>

          {/* Icon + name */}
          <div className="flex items-center gap-3 mb-4" data-tour={!task&&!docked?'name-input-row':undefined}>
            <button onClick={()=>setIconSheetOpen(true)}
              className={`relative w-16 h-16 rounded-2xl flex items-center justify-center shrink-0 transition-colors ${docked&&!color?'bg-gray-100 text-gray-500 active:bg-gray-200':'text-white bg-white/20 active:bg-white/30'}`}
              style={color?{background:color}:{}}>
              {(()=>{const Ic=getTaskIcon(icon);return <Ic size={32} className={docked&&!color?'text-gray-500':'text-white'}/>;})()}
              <div className="absolute bottom-0.5 right-0.5 w-5 h-5 bg-white rounded-full flex items-center justify-center shadow-sm">
                <AppIcons.pencil size={11} className="text-gray-500"/>
              </div>
            </button>
            <div className="flex-1 min-w-0">
              {(mode==='scheduled'||mode==='recurring')&&startTime&&(
                <p className={`text-xs mb-0.5 ${docked?'text-gray-500':'text-white/60'}`}>{startTime}{computedEnd?`〜${computedEnd}`:''}{mode==='recurring'&&` · ${tr('taskModalRecurringSuffix')}`}</p>
              )}
              {mode==='allday'&&(
                <p className={`text-xs mb-0.5 ${docked?'text-gray-500':'text-white/60'}`}>{tr('taskModalAllDay')}</p>
              )}
              <div className={`flex items-center gap-2 border-b pb-1 ${docked?'border-gray-200':'border-white/30'}`}>
                <input ref={nameInputRef} type="text" value={name} onChange={e=>{const v=e.target.value;setName(v);if(autoIcon)setIcon(defaultIconKey(v));}}
                  placeholder={voiceState==='recording'?tr('voiceInputRecordingLabel'):tr('taskModalNamePlaceholder')}
                  className={`flex-1 min-w-0 bg-transparent text-lg font-medium outline-none ${docked?'text-gray-800 placeholder-gray-400':'text-white placeholder-white/40'}`}/>
                {voiceInputSupported()&&(
                  <button type="button" onClick={toggleVoiceInput} disabled={voiceState==='processing'}
                    className={`shrink-0 h-8 rounded-full flex items-center justify-center transition-colors ${voiceState==='recording'?'w-12 bg-white text-[var(--c-primary)]':docked?'w-8 bg-gray-100 text-gray-500 active:bg-gray-200':'w-8 bg-white/20 text-white active:bg-white/30'}`}>
                    {voiceState==='recording'?<VoiceWaveform level={voiceLevel} size="small"/>:<AppIcons.mic size={15}/>}
                  </button>
                )}
              </div>
              {voiceError&&<p className={`text-xs mt-1 ${docked?'text-[#D97A7A]':'text-red-100'}`}>{voiceError}</p>}
            </div>
          </div>

          {/* Tabs */}
          <div className={`flex rounded-xl p-1 mb-3 ${docked?'bg-gray-100':'bg-white/20'}`}>
            {([['later',tr('modeLater')],['scheduled',tr('modeScheduled')],['recurring',tr('modeRecurring')]] as [TaskMode,string][]).map(([m,l])=>(
              <button key={m} onClick={()=>setMode(m)}
                data-tour={!task&&!docked&&m==='later'?'tab-later':undefined}
                className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-colors ${mode===m?(docked?'bg-white text-gray-800 shadow-sm':'bg-white/90 text-gray-800'):(docked?'text-gray-500':'text-white/70')}`}>
                {l}
              </button>
            ))}
          </div>
        </div>

          {/* Category file tabs */}
          <div className="tabs-scroll flex items-end" style={{overflowX:'auto',WebkitOverflowScrolling:'touch',touchAction:'pan-x',marginLeft:'-16px',marginRight:'-16px',paddingLeft:'16px'}}>
            {([{id:null as string|null,name:tr('fileTabAll')},...customTabs]).map(tab=>{
              const active=category===tab.id;
              return (
                <button key={tab.id??'all'} onClick={()=>setCategory(tab.id)}
                  style={active?{
                    width:'76px',padding:'6px 10px 8px',background:'#F9FAFB',color:'#374151',fontWeight:700,fontSize:'0.8125rem',
                    border:'none',borderRadius:'12px 12px 0 0',marginBottom:'-2px',flexShrink:0,
                    overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                  }:docked?{
                    width:'76px',padding:'4px 10px 6px',background:'rgba(0,0,0,0.04)',color:'#6B7280',fontWeight:600,fontSize:'0.8125rem',
                    border:'none',borderRadius:'12px 12px 0 0',marginBottom:'2px',flexShrink:0,
                    overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                  }:{
                    width:'76px',padding:'4px 10px 6px',background:'rgba(255,255,255,0.2)',color:'rgba(255,255,255,0.8)',fontWeight:600,fontSize:'0.8125rem',
                    border:'none',borderRadius:'12px 12px 0 0',marginBottom:'2px',flexShrink:0,
                    overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                  }}>{tab.name}</button>
              );
            })}
          </div>
        </div>

        {/* ── White content ── */}
        {/* カード自体のCSS宣言サイズ（h-[...]）はキーボードの有無に関わらず常に同じ。
            通常時はflex-1でカードの残り高さにそのまま合わせる。
            キーボード表示中だけ、上のuseEffectがvisualViewport基準でmax-heightを
            インラインstyleとして設定し、「見える窓」をキーボード上端までに制限する
            （＝スクロールして最後までたどり着けば必ずキーボードの上に表示される）。
            キーボードを閉じるとmax-heightは解除され、flex-1の挙動にそのまま戻る。
            角丸はdockedだけ下側を付ける（embedされたカードらしく見せるため）、
            editPanelは画面端に張り付くので角丸無し */}
        {/* WebKitの既知の癖: overflow-y:autoな要素自身、または祖先要素にCSS transformが
            掛かっていると、タッチ操作でスクロールできなくなることがある（JSから
            scrollTopを直接動かすと効く＝スクロール機構自体は正常、という症状で発覚。
            実機のSafari Web Inspectorで確認済み）。かつてカード側（祖先）に
            キーボード表示中のズレ補正としてtranslateYを掛けていた時期があり、
            その影響を遮断するため白コンテンツ自身にtransform:translateZ(0)を
            指定して独立コンポジットレイヤーに乗せる対策を入れていたが、カード側の
            ズレ補正はtransformではなくbottom/topプロパティに置き換え済み（上の
            useEffect参照）のため、祖先にtransformは一切掛かっていない。
            この状態でもなお白コンテンツ自身のtransform:translateZ(0)が残っていると、
            -webkit-overflow-scrolling:touchとtransformの組み合わせ自体がWebKitで
            タッチスクロールを阻害する別の既知の癖に該当しうるため撤去した。
            新しくここにtransformを追加しないこと（タッチスクロールが効かなくなる
            不具合が再発する） */}
        <div ref={contentRef} className={`bg-gray-50 overflow-y-auto overscroll-contain flex-1 min-h-0 ${docked?'rounded-b-2xl':editPanel?'':'lg:rounded-b-3xl'}`}
          style={{WebkitOverflowScrolling:'touch'}}>
          {/* Recurring settings */}
          {mode==='recurring'&&(
            <>
              {/* Type selector */}
              <div className="bg-white mx-3 mt-3 rounded-2xl p-4">
                <div className="flex items-center gap-2 mb-3">
                  <AppIcons.repeat size={18} className="text-gray-600"/>
                  <span className="text-sm font-semibold text-gray-800">{tr('modeRecurring')}</span>
                </div>
                <div className="relative">
                  <div className="flex gap-2 overflow-x-auto pb-0.5" style={{scrollbarWidth:'none',WebkitOverflowScrolling:'touch'} as React.CSSProperties}>
                    {(['daily','weekly','monthly','yearly','custom'] as const).map((r,i)=>(
                      <button key={r} onClick={()=>{if(r==='custom'&&!isPremium){setModalProPrompt(tr('proFeatureCustomRepeat'));return;}setRecur(r);}}
                        className={`shrink-0 px-4 py-2 rounded-full text-sm font-semibold inline-flex items-center gap-1.5 ${recur===r?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                        {[tr('recPresetDaily'),tr('recPresetWeekly'),tr('recPresetMonthly'),tr('recPresetYearly'),tr('recPresetCustom')][i]}
                        {r==='custom'&&<span className={`inline-flex items-center border rounded px-1 py-0.5 text-[9px] font-bold leading-none tracking-wide ${recur===r?'border-white/60 text-white/80':'border-gray-300 text-gray-400'}`}>PRO</span>}
                      </button>
                    ))}
                  </div>
                  {/* 単語の長い言語だと横スクロールが必要になり最後の選択肢が隠れるため、
                      まだ続きがあることが分かるよう右端にフェードを重ねる */}
                  <div className="pointer-events-none absolute right-0 top-0 bottom-0.5 w-8" style={{background:'linear-gradient(to right, transparent, white)'}}/>
                </div>
              </div>

              {/* Custom 3-block UI */}
              {recur==='custom'&&(
                <>
                  {/* Summary */}
                  <div className="mx-3 mt-3 bg-[var(--c-primary)] rounded-2xl px-4 py-3">
                    <p className="text-white text-sm font-bold">{language==='ja'?summarizeCustomRec(customRec):language==='ko'?summarizeCustomRecKo(customRec):language==='zh-TW'?summarizeCustomRecZhTw(customRec):language==='es'?summarizeCustomRecEs(customRec):language==='pt'?summarizeCustomRecPt(customRec):language==='vi'?summarizeCustomRecVi(customRec):language==='th'?summarizeCustomRecTh(customRec):language==='id'?summarizeCustomRecId(customRec):summarizeCustomRecEn(customRec)}</p>
                  </div>

                  {/* ① 間隔 */}
                  <div className="bg-white mx-3 mt-3 rounded-2xl p-4">
                    <p className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-4">{tr('customRecIntervalLabel')}</p>
                    <div className="flex items-center justify-center gap-5 mb-4">
                      <button onClick={()=>setCR('interval',Math.max(1,customRec.interval-1))}
                        className="w-11 h-11 rounded-full bg-gray-100 text-xl font-bold text-gray-600 flex items-center justify-center">−</button>
                      <span className="text-4xl font-black text-gray-900 min-w-[2.5rem] text-center">{customRec.interval}</span>
                      <button onClick={()=>setCR('interval',customRec.interval+1)}
                        className="w-11 h-11 rounded-full bg-gray-100 text-xl font-bold text-gray-600 flex items-center justify-center">+</button>
                    </div>
                    <div className="flex gap-2">
                      {(['hour','day','week','month','year'] as const).map((u,i)=>(
                        <button key={u} onClick={()=>setCR('frequency',u)}
                          className={`flex-1 py-2.5 rounded-full text-sm font-semibold ${customRec.frequency===u?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                          {tr((['customRecUnitHour','customRecUnitDay','customRecUnitWeek','customRecUnitMonth','customRecUnitYear'] as const)[i])}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* ② 実行タイミング */}
                  {customRec.frequency!=='day'&&customRec.frequency!=='hour'&&(
                    <div className="bg-white mx-3 mt-3 rounded-2xl p-4">
                      <p className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-4">{tr('customRecTimingLabel')}</p>

                      {customRec.frequency==='week'&&(
                        <div className="flex gap-1.5">
                          {DAY_NAMES.map((n,i)=>(
                            <button key={i} onClick={()=>{
                              const wds=customRec.weekdays??[];
                              setCR('weekdays',wds.includes(i)?wds.filter(x=>x!==i):[...wds,i]);
                            }}
                              className={`flex-1 h-10 rounded-full text-sm font-semibold ${(customRec.weekdays??[]).includes(i)?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                              {dayNameFor(language,i)}
                            </button>
                          ))}
                        </div>
                      )}

                      {customRec.frequency==='month'&&(
                        <>
                          <div className="flex gap-2 mb-4">
                            <button onClick={()=>setCR('monthlyType','date')}
                              className={`flex-1 py-2 rounded-full text-sm font-semibold ${customRec.monthlyType!=='weekday'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                              {tr('customRecByDate')}
                            </button>
                            <button onClick={()=>setCR('monthlyType','weekday')}
                              className={`flex-1 py-2 rounded-full text-sm font-semibold ${customRec.monthlyType==='weekday'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                              {tr('customRecByWeekday')}
                            </button>
                          </div>
                          {customRec.monthlyType!=='weekday'?(
                            <div className="flex gap-2 overflow-x-auto pb-0.5" style={{scrollbarWidth:'none'} as React.CSSProperties}>
                              {([1,5,10,15,20,25,'last' as const]).map(d=>(
                                <button key={String(d)} onClick={()=>setCR('dayOfMonth',d)}
                                  className={`shrink-0 px-3 py-2 rounded-full text-sm font-semibold ${customRec.dayOfMonth===d?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                                  {d==='last'?tr('customRecLastDay'):(language==='ja'?`${d}日`:language==='ko'?`${d}일`:language==='zh-TW'?`${d}日`:String(d))}
                                </button>
                              ))}
                            </div>
                          ):(
                            <div className="space-y-3">
                              <div className="flex gap-1.5 overflow-x-auto pb-0.5" style={{scrollbarWidth:'none'} as React.CSSProperties}>
                                {([1,2,3,4,'last' as const]).map(wn=>(
                                  <button key={String(wn)} onClick={()=>setCR('weekNumber',wn)}
                                    className={`shrink-0 flex-1 py-2 rounded-full text-sm font-semibold min-w-[3rem] ${customRec.weekNumber===wn?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                                    {wn==='last'?tr('customRecLastWeek'):(language==='ja'?`第${wn}`:language==='ko'?['','첫째','둘째','셋째','넷째'][wn]:language==='zh-TW'?`第${wn}`:language==='es'?['','1.º','2.º','3.º','4.º'][wn]:language==='pt'?['','1º','2º','3º','4º'][wn]:language==='vi'?['','1','2','3','4'][wn]:language==='th'?['','1','2','3','4'][wn]:language==='id'?['','ke-1','ke-2','ke-3','ke-4'][wn]:['','1st','2nd','3rd','4th'][wn])}
                                  </button>
                                ))}
                              </div>
                              <div className="flex gap-1.5">
                                {DAY_NAMES.map((n,i)=>(
                                  <button key={i} onClick={()=>setCR('weekday',i)}
                                    className={`flex-1 h-9 rounded-full text-sm font-semibold ${customRec.weekday===i?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                                    {dayNameFor(language,i)}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}

                      {customRec.frequency==='year'&&(
                        <div className="space-y-3">
                          <div>
                            <p className="text-xs text-gray-400 mb-2">{tr('customRecMonthLabel')}</p>
                            <div className="flex gap-1.5 overflow-x-auto pb-0.5" style={{scrollbarWidth:'none'} as React.CSSProperties}>
                              {Array.from({length:12},(_,i)=>(
                                <button key={i} onClick={()=>setCR('yearMonth',i+1)}
                                  className={`shrink-0 w-12 h-10 rounded-full text-sm font-semibold ${customRec.yearMonth===i+1?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                                  {language==='ja'?`${i+1}月`:language==='ko'?`${i+1}월`:language==='zh-TW'?`${i+1}月`:language==='es'?MONTH_NAMES_ES[i].slice(0,3)+'.':language==='pt'?MONTH_NAMES_PT[i].slice(0,3)+'.':language==='vi'?`T${i+1}`:language==='th'?MONTH_NAMES_TH[i].slice(0,3):language==='id'?MONTH_NAMES_ID[i].slice(0,3):MONTH_NAMES_EN[i].slice(0,3)}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div>
                            <p className="text-xs text-gray-400 mb-2">{tr('customRecDayLabel')}</p>
                            <div className="flex gap-1.5 overflow-x-auto pb-0.5" style={{scrollbarWidth:'none'} as React.CSSProperties}>
                              {[1,5,10,15,20,25,0].map(d=>(
                                <button key={d} onClick={()=>setCR('yearDay',d)}
                                  className={`shrink-0 px-3 py-2 rounded-full text-sm font-semibold ${customRec.yearDay===d?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                                  {d===0?tr('customRecLastDay'):(language==='ja'?`${d}日`:language==='ko'?`${d}일`:language==='zh-TW'?`${d}日`:String(d))}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ③ 終了条件 */}
                  <div className="bg-white mx-3 mt-3 rounded-2xl p-4 overflow-hidden">
                    <p className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-4">{tr('customRecEndLabel')}</p>
                    <div className="flex gap-2 mb-4">
                      {([['never','customRecEndNever'],['date','customRecEndDate'],['count','customRecEndCount']] as const).map(([t,lk])=>(
                        <button key={t} onClick={()=>setCR('endType',t)}
                          className={`flex-1 py-2 rounded-full text-xs font-semibold ${customRec.endType===t?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                          {tr(lk)}
                        </button>
                      ))}
                    </div>
                    {customRec.endType==='date'&&(
                      <input type="date" value={customRec.endDate??''} onChange={e=>setCR('endDate',e.target.value)}
                        className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 outline-none w-full block" style={{boxSizing:'border-box'}}/>
                    )}
                    {customRec.endType==='count'&&(
                      <div className="flex items-center gap-3">
                        <button onClick={()=>setCR('endCount',Math.max(1,(customRec.endCount??10)-1))}
                          className="w-10 h-10 rounded-full bg-gray-100 text-xl font-bold text-gray-600 flex items-center justify-center">−</button>
                        <span className="text-2xl font-black text-gray-900">{customRec.endCount??10}</span>
                        <button onClick={()=>setCR('endCount',(customRec.endCount??10)+1)}
                          className="w-10 h-10 rounded-full bg-gray-100 text-xl font-bold text-gray-600 flex items-center justify-center">+</button>
                        <span className="text-sm text-gray-600">{tr('customRecTimesSuffix')}</span>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {/* Settings card */}
          <div className="bg-white mx-3 mt-3 rounded-2xl overflow-hidden">

            {/* 日付 — scheduled/allday */}
            {(mode==='scheduled'||mode==='allday')&&(
              <>
                <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50" onClick={()=>setDateOpen(o=>!o)}>
                  <AppIcons.calendar size={18} className="text-gray-400 shrink-0"/>
                  <span className="flex-1 text-left text-sm font-medium text-gray-800">{taskDateLabel()}</span>
                  <span style={{transform:dateOpen?'rotate(90deg)':'none',transition:'transform 0.15s',display:'inline-flex'}}>
                    <AppIcons.caretRight size={14} className="text-gray-300"/>
                  </span>
                </button>
                {dateOpen&&(
                  <div className="px-3 pb-3">
                    <div className="flex items-center justify-between py-2">
                      <span className="text-sm font-bold text-gray-800">{language==='ja'?`${calVm.year}年${calVm.month+1}月`:language==='ko'?`${calVm.year}년 ${calVm.month+1}월`:language==='zh-TW'?`${calVm.year}年${calVm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[calVm.month]} de ${calVm.year}`:language==='pt'?`${MONTH_NAMES_PT[calVm.month]} de ${calVm.year}`:language==='vi'?`Tháng ${calVm.month+1}, ${calVm.year}`:language==='th'?`${MONTH_NAMES_TH[calVm.month]} ${calVm.year}`:language==='id'?`${MONTH_NAMES_ID[calVm.month]} ${calVm.year}`:`${MONTH_NAMES_EN[calVm.month]} ${calVm.year}`}</span>
                      <div className="flex gap-1">
                        <button onClick={()=>setCalVm(m=>shiftMonth(m.year,m.month,-1))} className="w-7 h-7 flex items-center justify-center text-gray-500 rounded-lg bg-gray-100"><AppIcons.caretLeft size={14}/></button>
                        <button onClick={()=>setCalVm(m=>shiftMonth(m.year,m.month,1))} className="w-7 h-7 flex items-center justify-center text-gray-500 rounded-lg bg-gray-100"><AppIcons.caretRight size={14}/></button>
                      </div>
                    </div>
                    <div className="grid grid-cols-7 mb-1">
                      {DAY_NAMES.map((n,i)=>(
                        <div key={i} className={`text-center text-[11px] font-semibold py-1 text-gray-400`}>{dayNameFor(language,i)}</div>
                      ))}
                    </div>
                    <div className="grid grid-cols-7">
                      {calDays.map((d,i)=>{
                        const isSel=d===taskDate, isToday=d===todayStr();
                        return (
                          <button key={i} disabled={!d} onClick={()=>{if(d){setTaskDate(d);setDateOpen(false);}}} className="flex items-center justify-center py-1">
                            <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${!d?'':isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-100 font-bold text-gray-900':'text-gray-600'}`}>
                              {d?new Date(d+'T12:00:00').getDate():''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="h-px bg-gray-100 mx-4"/>
              </>
            )}

            {/* 開始時刻 + 終日トグル — scheduled/recurring/allday */}
            {(mode==='scheduled'||mode==='recurring'||mode==='allday')&&(<>
              <div className="h-px bg-gray-100 mx-4"/>
              <div className="w-full flex items-center gap-3 px-4 py-3.5" data-tour={!task&&!docked?'start-time-row':undefined}>
                <AppIcons.clock size={18} className="text-gray-400 shrink-0"/>
                <span className="text-sm font-medium text-gray-800 shrink-0">{tr('fieldStartTime')}</span>
                <button onClick={()=>setMode(m=>m==='allday'?prevModeRef.current:'allday')}
                  className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${mode==='allday'?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
                  <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${mode==='allday'?'left-[22px]':'left-0.5'}`}/>
                </button>
                <span className="text-xs text-gray-400 shrink-0">{tr('taskModalAllDay')}</span>
                {mode!=='allday'&&(
                  <button className="flex-1 flex items-center justify-end gap-1" onClick={()=>setTPOpen(true)}>
                    <span className="text-sm text-gray-500">{startTime}{computedEnd?`〜${computedEnd}`:''}</span>
                    <AppIcons.caretRight size={14} className="text-gray-300"/>
                  </button>
                )}
              </div>
            </>)}

            {/* 所要時間 — not shown for allday */}
            {mode!=='allday'&&(<>
              <div className="h-px bg-gray-100 mx-4"/>
              <div className="w-full flex items-center gap-3 px-4 py-2.5">
                <AppIcons.clock size={18} className="text-gray-400 shrink-0"/>
                <span className="text-sm font-medium text-gray-800 shrink-0">{tr('fieldDuration')}</span>
                <div className="flex gap-1.5 overflow-x-auto" style={{scrollbarWidth:'none',WebkitOverflowScrolling:'touch'} as React.CSSProperties}>
                  {(language==='ja'?DUR_OPTS:language==='ko'?DUR_OPTS_KO:language==='zh-TW'?DUR_OPTS_ZH_TW:language==='es'?DUR_OPTS_ES:language==='pt'?DUR_OPTS_PT:language==='vi'?DUR_OPTS_VI:language==='th'?DUR_OPTS_TH:language==='id'?DUR_OPTS_ID:DUR_OPTS_EN).map(({v,l})=>(
                    <button key={v} onClick={()=>{setDur(v);setCDurOpen(false);}}
                      className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold ${duration===v&&!custDurOpen?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                      {l}
                    </button>
                  ))}
                  <button onClick={()=>setCDurOpen(o=>!o)}
                    className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold ${custDurOpen?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                    {tr('recPresetCustom')}
                  </button>
                </div>
              </div>
            </>)}

            {/* アラート — scheduled/recurring only */}
            {(mode==='scheduled'||mode==='recurring')&&(
              <>
                <div className="h-px bg-gray-100 mx-4"/>
                <div className="w-full flex items-center gap-3 px-4 py-2.5">
                  <AppIcons.bell size={18} className="text-gray-400 shrink-0"/>
                  <span className="text-sm font-medium text-gray-800 shrink-0">{tr('fieldAlert')}</span>
                  <div className="flex gap-1.5 overflow-x-auto" style={{scrollbarWidth:'none',WebkitOverflowScrolling:'touch'} as React.CSSProperties}>
                    {(language==='ja'?NOTIF_OPTS:language==='ko'?NOTIF_OPTS_KO:language==='zh-TW'?NOTIF_OPTS_ZH_TW:language==='es'?NOTIF_OPTS_ES:language==='pt'?NOTIF_OPTS_PT:language==='vi'?NOTIF_OPTS_VI:language==='th'?NOTIF_OPTS_TH:language==='id'?NOTIF_OPTS_ID:NOTIF_OPTS_EN).map(({v,l})=>(
                      <button key={v} onClick={()=>toggleNotif(v)}
                        className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold ${notifications.includes(v)?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                        {l}
                      </button>
                    ))}
                    <button onClick={()=>setCNOpen(o=>!o)}
                      className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold ${custNotifOpen?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                      {tr('recPresetCustom')}
                    </button>
                  </div>
                </div>
                {notifications.filter(v=>!NOTIF_OPTS.find(o=>o.v===v)).length>0&&(
                  <div className="flex flex-wrap gap-2 px-4 pb-3">
                    {notifications.filter(v=>!NOTIF_OPTS.find(o=>o.v===v)).map(v=>(
                      <span key={v} className="inline-flex items-center gap-1 bg-[var(--c-primary)] text-white text-xs font-semibold px-2.5 py-1.5 rounded-full">
                        {language==='ja'?`${v}分前`:language==='ko'?`${v}분 전`:language==='zh-TW'?`${v}分鐘前`:language==='es'?`${v} min antes`:language==='pt'?`${v} min antes`:language==='vi'?`${v} phút trước`:language==='th'?`${v} นาทีก่อน`:language==='id'?`${v} mnt sebelum`:`${v}m before`}<button onClick={()=>setNotifs(prev=>prev.filter(x=>x!==v))} className="opacity-70 leading-none ml-0.5">×</button>
                      </span>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* 締切（PRO機能） */}
            {mode!=='recurring'&&(
              <>
                <div className="h-px bg-gray-100 mx-4"/>
                <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50"
                  onClick={()=>{ if(!isPremium){setModalProPrompt(tr('proFeatureDeadline'));return;} setDeadlineOpen(true); }}>
                  <AppIcons.deadline size={18} className="text-gray-400 shrink-0"/>
                  <span className="flex-1 text-left text-sm font-medium text-gray-800 flex items-center gap-1.5">
                    {tr('fieldDeadline')}
                    {!isPremium&&<AppIcons.lock size={11} className="text-gray-300"/>}
                  </span>
                  {deadlineDate&&<span className="text-xs text-gray-400">{deadlineDate.slice(5).replace('-','/')} {deadlineTime}</span>}
                  <AppIcons.caretRight size={14} className="text-gray-300"/>
                </button>
                {deadlineOpen&&isPremium&&(
                  // 日付・時刻の2つのネイティブinputを狭い横一列に押し込むレイアウトは、
                  // Safari実機で内部幅がCSSの想定より広く描画され重なる不具合が繰り返し
                  // 発生したため、タップでポップアップを開き縦に並べる方式に変更した。
                  // ポップアップ内は幅に余裕があるため、両方ともw-fullで確実に収まる。
                  // カードをflexのjustify-center/w-fullで中央寄せする方式だと、TaskModal自体が
                  // 既にfixed inset-0のため「fixed の中の fixed」の入れ子になり、実機Safariで
                  // 右端が画面外にはみ出す不具合が起きた（Chromiumでは再現しない）。
                  // 中央寄せの計算に頼らず、カード自身をleft-4/right-4で直接ビューポート端から
                  // 固定オフセットする方式にすることで、どんな入れ子状況でも幅がビューポート幅
                  // 基準で確定するようにした
                  <div className="fixed inset-0 z-[100] bg-black/40" onClick={()=>setDeadlineOpen(false)}>
                    <div className="fixed left-4 right-4 top-1/2 max-w-md mx-auto bg-white rounded-3xl max-h-[85vh] overflow-y-auto p-4" style={{transform:'translateY(-50%)'}} onClick={e=>e.stopPropagation()}>
                      <div className="flex items-center justify-between mb-3">
                        <p className="text-sm font-bold text-gray-900">{tr('fieldDeadline')}</p>
                        {deadlineDate&&(
                          <button onClick={()=>setDeadlineDate('')} className="text-xs text-gray-400 px-2">{tr('clearButton')}</button>
                        )}
                      </div>
                      {/* 締切日: ネイティブ<input type="date">は端末のシステム言語に従ってしまい
                          アプリ内の言語設定と食い違うため、時間指定タスクの日付選択と同じ
                          自前描画カレンダーを使う（下のcalDays/dayNameForと同じパターン） */}
                      <div className="mb-3">
                        <div className="flex items-center justify-between py-1">
                          <span className="text-sm font-bold text-gray-800">
                            {language==='ja'?`${deadlineCalVm.year}年${deadlineCalVm.month+1}月`:language==='ko'?`${deadlineCalVm.year}년 ${deadlineCalVm.month+1}월`:language==='zh-TW'?`${deadlineCalVm.year}年${deadlineCalVm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[deadlineCalVm.month]} de ${deadlineCalVm.year}`:language==='pt'?`${MONTH_NAMES_PT[deadlineCalVm.month]} de ${deadlineCalVm.year}`:language==='vi'?`Tháng ${deadlineCalVm.month+1}, ${deadlineCalVm.year}`:language==='th'?`${MONTH_NAMES_TH[deadlineCalVm.month]} ${deadlineCalVm.year}`:language==='id'?`${MONTH_NAMES_ID[deadlineCalVm.month]} ${deadlineCalVm.year}`:`${MONTH_NAMES_EN[deadlineCalVm.month]} ${deadlineCalVm.year}`}
                          </span>
                          <div className="flex gap-1">
                            <button onClick={()=>setDeadlineCalVm(m=>shiftMonth(m.year,m.month,-1))} className="w-7 h-7 flex items-center justify-center text-gray-500 rounded-lg bg-gray-100"><AppIcons.caretLeft size={14}/></button>
                            <button onClick={()=>setDeadlineCalVm(m=>shiftMonth(m.year,m.month,1))} className="w-7 h-7 flex items-center justify-center text-gray-500 rounded-lg bg-gray-100"><AppIcons.caretRight size={14}/></button>
                          </div>
                        </div>
                        <div className="grid grid-cols-7 mb-1">
                          {DAY_NAMES.map((n,i)=>(
                            <div key={i} className="text-center text-[11px] font-semibold py-1 text-gray-400">{dayNameFor(language,i)}</div>
                          ))}
                        </div>
                        <div className="grid grid-cols-7">
                          {deadlineCalDays.map((d,i)=>{
                            const isSel=d===deadlineDate, isToday=d===todayStr();
                            return (
                              <button key={i} disabled={!d} onClick={()=>{if(d) setDeadlineDate(d);}} className="flex items-center justify-center py-1">
                                <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${!d?'':isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-100 font-bold text-gray-900':'text-gray-600'}`}>
                                  {d?new Date(d+'T12:00:00').getDate():''}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {!deadlineDate&&(
                          <p className="text-xs text-gray-400 mt-1">{tr('deadlineDatePlaceholder')}</p>
                        )}
                      </div>
                      <input type="time" value={deadlineTime} onChange={e=>setDeadlineTime(e.target.value)}
                        className="border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 outline-none mb-4" style={{boxSizing:'border-box',width:'55%'}}/>
                      {deadlineDate&&(
                        <>
                          <p className="text-xs text-gray-400 mb-1.5">{tr('deadlineNotifyTiming')}</p>
                          <div className="flex flex-wrap gap-1.5 pb-1">
                            {(language==='ja'?DEADLINE_NOTIFY_OPTS:language==='ko'?DEADLINE_NOTIFY_OPTS_KO:language==='zh-TW'?DEADLINE_NOTIFY_OPTS_ZH_TW:language==='es'?DEADLINE_NOTIFY_OPTS_ES:language==='pt'?DEADLINE_NOTIFY_OPTS_PT:language==='vi'?DEADLINE_NOTIFY_OPTS_VI:language==='th'?DEADLINE_NOTIFY_OPTS_TH:language==='id'?DEADLINE_NOTIFY_OPTS_ID:DEADLINE_NOTIFY_OPTS_EN).map(({v,l})=>(
                              <button key={v} onClick={()=>setDeadlineNotify(v)}
                                className={`px-3 py-1 rounded-full text-xs font-semibold ${deadlineNotify===v?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>{l}</button>
                            ))}
                          </div>
                          {deadlineNotify==='auto'&&(
                            <div className="mt-2 bg-gray-50 rounded-xl p-3 space-y-2.5">
                              <p className="text-xs font-semibold text-gray-500">{tr('deadlinePreviewLabel').replace('{n}',()=>String(computeDeadlineFires(`${deadlineDate}T${deadlineTime||'18:00'}`,'auto').length))}</p>
                              {computeDeadlineFires(`${deadlineDate}T${deadlineTime||'18:00'}`,'auto')
                                .sort((a,b)=>a.fireMs-b.fireMs)
                                .map(fire=>{
                                  const d=new Date(fire.fireMs);
                                  const w=dayNameFor(language,d.getDay());
                                  const label=`${d.getMonth()+1}/${d.getDate()}(${w}) ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
                                  return (
                                    <div key={fire.key}>
                                      <p className="text-[11px] text-gray-400">{label}</p>
                                      <p className="text-xs text-gray-700">{deadlineAlertBody(name.trim()||tr('notifThisTaskFallback'),fire,tr)}</p>
                                    </div>
                                  );
                                })}
                            </div>
                          )}
                        </>
                      )}
                      <button onClick={()=>setDeadlineOpen(false)}
                        className="w-full mt-4 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white active:opacity-80">
                        {tr('taskModalDone')}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* 住所（全タスクタイプ。「あとでやる」は地図で選んだ場所に限り場所で通知するPROトグル付き） */}
            <div className="h-px bg-gray-100 mx-4"/>
            <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50"
              onClick={()=>setAddressOpen(o=>!o)}>
              <AppIcons.location size={18} className="text-gray-400 shrink-0"/>
              <span className="flex-1 text-left text-sm font-medium text-gray-800">{tr('fieldAddress')}</span>
              {address&&<span className="text-xs text-gray-400 truncate max-w-[140px]">{address}</span>}
              <span style={{transform:addressOpen?'rotate(90deg)':'none',transition:'transform 0.15s',display:'inline-flex'}}>
                <AppIcons.caretRight size={14} className="text-gray-300"/>
              </span>
            </button>
            {addressOpen&&(
              <div className="px-4 pt-3 pb-4">
                {addressMapMode?(
                  <ShopMapPicker
                    initialCenter={addressMapCenter??{lat:35.681236,lng:139.767125}}
                    onConfirm={loc=>{setAddress(loc.name);setTaskLocation({name:loc.name,lat:loc.lat,lng:loc.lng});setAddressMapMode(false);setAddressMapCenter(null);}}
                    onCancel={()=>{setAddressMapMode(false);setAddressMapCenter(null);}}/>
                ):(
                  <>
                    {/* 場所で通知（「あとでやる」限定・PRO機能。地図で選んだ場所にのみ設定できる） */}
                    {mode==='later'&&(
                      <div className="mb-3">
                        <button className="w-full flex items-center gap-2"
                          onClick={async()=>{
                            if(!isPremium){ setModalProPrompt(tr('proFeatureLocationNotify')); return; }
                            if(locationNotify){ setLocationNotify(false); return; }
                            if(!taskLocation){ setLocError(tr('taskLocationNeedsMapNote')); return; }
                            if(atLocationLimit){ setLocError(tr('taskLocationLimitReached')); return; }
                            const ok=await (onRequestLocationPermission?onRequestLocationPermission('task_location'):ensureGeofencePermission('task_location'));
                            if(!ok){ setLocError(tr('taskLocationPermError')); return; }
                            setLocationNotify(true);
                            setLocError(null);
                          }}>
                          <AppIcons.bell size={16} className="text-gray-400 shrink-0"/>
                          <span className="flex-1 text-left text-sm font-medium text-gray-800 flex items-center gap-1.5">
                            {tr('fieldLocationNotify')}
                            {!isPremium&&<AppIcons.lock size={11} className="text-gray-300"/>}
                          </span>
                          <span className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${locationNotify?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
                            <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${locationNotify?'left-[18px]':'left-0.5'}`}/>
                          </span>
                        </button>
                        {locError&&<p className="text-xs text-[#D97A7A] mt-2">{locError}</p>}
                        {locationNotify&&taskLocPermStatus&&
                          (taskLocPermStatus.location==='denied'||taskLocPermStatus.location==='limited'||taskLocPermStatus.notifications==='denied')&&(
                          <p className="text-xs text-[#D97A7A] mt-2 leading-relaxed">
                            {tr('taskLocationPermRevokedNote')}
                          </p>
                        )}
                      </div>
                    )}
                    <input value={address} onChange={e=>{
                        const v=e.target.value;
                        setAddress(v);
                        if(!v.trim()){ setTaskLocation(null); setLocationNotify(false); }
                      }}
                      placeholder={tr('addressPlaceholder')}
                      className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 mb-3"/>
                    <div className="flex gap-2">
                      <button onClick={()=>{setAddressMapCenter(null);setAddressMapMode(true);}}
                        className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
                        {tr('pickOnMapButton')}
                      </button>
                      <button onClick={()=>{
                          setAddressLocating(true);
                          getCurrentCoords(10000).then(loc=>{
                            setAddressLocating(false);
                            if(!loc) return;
                            setAddressMapCenter(loc);
                            setAddressMapMode(true);
                          });
                        }} disabled={addressLocating}
                        className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200 disabled:opacity-40">
                        {addressLocating?tr('gettingLocationLabel'):tr('useCurrentLocationButton')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 経過確認フォローアップ（あとでやる・時間指定限定）。完了後に様子を確認したいタスク向け */}
            {followUpModeOk&&(<>
              <div className="h-px bg-gray-100 mx-4"/>
              <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50"
                onClick={()=>{ if(!followUpEnabled&&!isPremium){ setModalProPrompt(tr('proFeatureFollowUp')); return; } setFollowUpEnabled(v=>!v); }}>
                <AppIcons.clock size={18} className="text-gray-400 shrink-0"/>
                <span className="flex-1 text-left text-sm font-medium text-gray-800 flex items-center gap-1.5">
                  {tr('fieldFollowUp')}
                  {!isPremium&&<AppIcons.lock size={11} className="text-gray-300"/>}
                </span>
                <span className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${followUpEnabled?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
                  <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${followUpEnabled?'left-[18px]':'left-0.5'}`}/>
                </span>
              </button>
              {followUpEnabled&&(
                <div className="px-4 pb-4">
                  <input value={followUpNote} onChange={e=>setFollowUpNote(e.target.value)}
                    placeholder={tr('followUpNotePlaceholder')}
                    className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 mb-3"/>
                  <div className="flex gap-2">
                    {([1,3,7] as const).map(d=>(
                      <button key={d} onClick={()=>{setFollowUpDays(d);setFollowUpCustomDate('');setFollowUpCustomOpen(false);}}
                        className={`flex-1 py-2 rounded-xl text-xs font-semibold ${!followUpCustomDate&&followUpDays===d?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-700'}`}>
                        {d===1?tr('followUpTiming1Day'):d===3?tr('followUpTiming3Days'):tr('followUpTiming1Week')}
                      </button>
                    ))}
                    <button onClick={()=>{setFollowUpCustomOpen(o=>!o);if(!followUpCustomDate) setFollowUpCustomDate(shiftDate(todayStr(),7));}}
                      className={`flex-1 py-2 rounded-xl text-xs font-semibold ${followUpCustomDate?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-700'}`}>
                      {tr('followUpTimingCustom')}
                    </button>
                  </div>
                  {followUpCustomOpen&&(
                    <div className="overflow-hidden rounded-xl border border-gray-200 mt-2">
                      <input type="date" value={followUpCustomDate} min={todayStr()}
                        onChange={e=>setFollowUpCustomDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-gray-50"/>
                    </div>
                  )}
                </div>
              )}
            </>)}

            {/* タグ */}
            <div className="h-px bg-gray-100 mx-4"/>
            <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50" onClick={()=>setTagOpen(o=>!o)}>
              <AppIcons.tag size={18} className="text-gray-400 shrink-0"/>
              <span className="flex-1 text-left text-sm font-medium text-gray-800">{tr('fieldTags')}</span>
              {tags.length>0&&(
                <div className="flex gap-1 shrink-0 max-w-[120px] overflow-hidden">
                  {tags.slice(0,2).map(t=>{
                    const td=globalTags.find(x=>x.name===t);
                    return td?(
                      <span key={t} className="text-xs px-1.5 py-0.5 rounded-full font-medium truncate max-w-[52px]"
                        style={{backgroundColor:td.color,color:getTagTextColor(td.color)}}>{t}</span>
                    ):null;
                  })}
                  {tags.length>2&&<span className="text-xs text-gray-400">+{tags.length-2}</span>}
                </div>
              )}
              <span style={{transform:tagOpen?'rotate(90deg)':'none',transition:'transform 0.15s',display:'inline-flex'}}>
                <AppIcons.caretRight size={14} className="text-gray-300"/>
              </span>
            </button>
            {tagOpen&&(
              <div className="px-4 pt-3 pb-4">
                {globalTags.length>0&&(
                  <div className="flex flex-wrap gap-2 mb-3">
                    {globalTags.map(td=>{
                      const active=tags.includes(td.name);
                      return (
                        <button key={td.name} onClick={()=>toggleTag(td.name)}
                          style={{backgroundColor:td.color,color:getTagTextColor(td.color)}}
                          className={`px-3 py-1 rounded-full text-sm font-medium transition-all ${active?'ring-2 ring-[var(--c-primary)] ring-offset-1':''}`}>
                          {td.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <button onClick={()=>{
                    if(task){ flushAndClose(); onOpenTagSettings?.(); return; }
                    if(hasChanges){ setTagNavConfirm(true); return; }
                    onOpenTagSettings?.();
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--c-primary)] px-3 py-1.5 rounded-full bg-gray-50">
                  <AppIcons.plus size={12}/>{tr('addTagButton')}
                </button>
              </div>
            )}

            {/* 完了チェックなし — 起床・出勤など記録専用の項目向け。scheduled/recurring/allday のみ */}
            {(mode==='scheduled'||mode==='recurring'||mode==='allday')&&(<>
              <div className="h-px bg-gray-100 mx-4"/>
              <div className="w-full flex items-center gap-3 px-4 py-3.5">
                <AppIcons.pin size={18} className="text-gray-400 shrink-0"/>
                <span className="flex-1 text-sm font-medium text-gray-800">{tr('fieldNoComplete')}</span>
                <button onClick={()=>setNoComplete(v=>!v)}
                  className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${noComplete?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
                  <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${noComplete?'left-[22px]':'left-0.5'}`}/>
                </button>
              </div>
            </>)}

            {/* サブタスク */}
            <div className="h-px bg-gray-100 mx-4"/>
            <div className="px-4 py-3">
              <div className="flex items-center gap-2">
                <AppIcons.checkSquare size={18} className="text-gray-400 shrink-0"/>
                <input type="text" value={subtaskInput} onChange={e=>setSubtaskInput(e.target.value)}
                  onKeyDown={e=>{if(e.key==='Enter'&&subtaskInput.trim()){setSubtasks(prev=>[...prev,{id:Date.now().toString(),name:subtaskInput.trim(),completed:false}]);setSubtaskInput('');}}}
                  placeholder={tr('subtaskPlaceholder')}
                  className="flex-1 text-sm text-gray-700 placeholder-gray-400 outline-none bg-gray-100 rounded-lg px-3 py-1.5"/>
                <button
                  disabled={!subtaskInput.trim()}
                  onClick={()=>{if(subtaskInput.trim()){setSubtasks(prev=>[...prev,{id:Date.now().toString(),name:subtaskInput.trim(),completed:false}]);setSubtaskInput('');}}}
                  className={`text-sm font-semibold shrink-0 px-3 py-1.5 rounded-lg transition-colors ${subtaskInput.trim()?'bg-gray-700 text-white active:bg-[#6a9677]':'bg-gray-100 text-gray-300'}`}>
                  {tr('addButton')}
                </button>
              </div>
              {subtasks.length>0&&(
                <div className="mt-2 space-y-1">
                  {subtasks.map((st,i)=>(
                    <div key={st.id} className="flex items-center gap-2 pl-7">
                      <button onClick={()=>setSubtasks(prev=>prev.map((s,j)=>j===i?{...s,completed:!s.completed}:s))}
                        className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 ${st.completed?'bg-[var(--c-primary)] border-[var(--c-primary)]':'border-gray-300'}`}>
                        {st.completed&&<AppIcons.checkSquare size={9} className="text-white"/>}
                      </button>
                      <span className={`flex-1 text-sm ${st.completed?'line-through text-gray-400':'text-gray-700'}`}>{st.name}</span>
                      <button onClick={()=>setSubtasks(prev=>prev.filter((_,j)=>j!==i))} className="text-gray-300 text-base leading-none px-1">×</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>

          {/* Memo */}
          <div className="bg-white mx-3 mt-3 rounded-2xl p-4">
            <textarea value={memo} onChange={e=>setMemo(e.target.value)}
              placeholder={tr('memoPlaceholder')} rows={3}
              className="w-full text-sm text-gray-700 placeholder-gray-400 outline-none resize-none bg-transparent"/>
          </div>

          {/* Delete */}
          {task&&onDelete&&(
            <button onClick={()=>setDeleteConfirm(true)}
              className="w-full mt-3 mb-2 py-3 text-sm text-[#D97A7A] font-medium">
              {tr('deleteTaskButton')}
            </button>
          )}
          <div className="h-6"/>
        </div>
      </div>
      {/* Icon & Color bottom sheet */}
      {iconSheetOpen&&(
        <div className="fixed inset-0 z-[100] bg-black/40 flex flex-col justify-end lg:justify-center" onClick={()=>setIconSheetOpen(false)}>
          <div className="bg-white rounded-t-3xl lg:rounded-b-3xl max-h-[78vh] flex flex-col w-full max-w-md mx-auto" onClick={e=>e.stopPropagation()}>
            <div className="flex justify-center pt-3 shrink-0"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
            <div className="flex items-center justify-between px-5 pt-3 pb-2 shrink-0">
              <span className="text-base font-bold text-gray-900">{tr('iconColorSheetTitle')}</span>
              <div className="flex items-center gap-2">
                <button onClick={()=>{setIconSheetOpen(false);setAutoIcon(false);}} className="px-4 py-1.5 bg-gray-700 text-white text-sm font-semibold rounded-full">{tr('taskModalSave')}</button>
              </div>
            </div>
            <div className="overflow-y-auto px-5 pb-10 flex-1">
              {/* Icon search */}
              <div className="relative mb-4">
                <AppIcons.search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"/>
                <input type="text" value={iconQuery} onChange={e=>setIconQuery(e.target.value)}
                  placeholder={tr('iconSearchPlaceholder')}
                  className="w-full bg-gray-50 rounded-xl pl-9 pr-3 py-2.5 text-sm outline-none"/>
              </div>
              {iconQuery.trim()?(
                <div className="mb-5">
                  <p className="text-xs font-bold text-gray-400 mb-2">{tr('iconSearchResults')}</p>
                  {(()=>{
                    const q=iconQuery.trim().toLowerCase();
                    const results=ICON_OPTIONS.filter(o=>o.label.includes(iconQuery.trim())||o.labelEn.toLowerCase().includes(q)||o.labelKo.includes(iconQuery.trim())||o.labelZhTw.includes(iconQuery.trim()));
                    if(results.length===0) return <p className="text-sm text-gray-400 text-center py-6">{tr('iconSearchEmpty')}</p>;
                    return <div className="grid grid-cols-5 gap-2">{results.map(renderIconBtn)}</div>;
                  })()}
                </div>
              ):(<>
                {/* Color */}
                <p className="text-xs font-bold text-gray-400 mb-2 mt-1">{tr('colorSectionLabel')}</p>
                <div className="tabs-scroll flex gap-2 mb-4"
                  style={{overflowX:'auto',WebkitOverflowScrolling:'touch',overflowY:'visible',touchAction:'pan-x',paddingTop:'5px',paddingBottom:'5px',marginLeft:'-20px',marginRight:'-20px',paddingLeft:'20px',paddingRight:'20px'}}>
                  {TASK_COLORS.map((c,i)=>(
                    <button key={i} onClick={()=>setColor(c)}
                      className={`shrink-0 w-8 h-8 rounded-full border-2 transition-all ${color===c?'border-gray-800 scale-110':'border-gray-100'}`}
                      style={{background:c||'#E5E7EB'}}/>
                  ))}
                </div>
                {/* Recent */}
                {recentIcons.length>0&&(
                  <>
                    <p className="text-xs font-bold text-gray-400 mb-2">{tr('recentIconsLabel')}</p>
                    <div className="grid grid-cols-5 gap-2 mb-5">
                      {recentIcons.map(key=>{
                        const opt=ICON_OPTIONS.find(o=>o.key===key);
                        if(!opt) return null;
                        return renderIconBtn(opt);
                      })}
                    </div>
                  </>
                )}
                {/* Categories */}
                {ICON_CATEGORIES.map(cat=>(
                  <div key={cat.label} className="mb-5">
                    <p className="text-xs font-bold text-gray-400 mb-2">{language==='ja'?cat.label:language==='ko'?cat.labelKo:language==='zh-TW'?cat.labelZhTw:language==='es'?cat.labelEs:language==='pt'?cat.labelPt:language==='vi'?cat.labelVi:language==='th'?cat.labelTh:language==='id'?cat.labelId:cat.labelEn}</p>
                    <div className="grid grid-cols-5 gap-2">
                      {cat.icons.map(renderIconBtn)}
                    </div>
                  </div>
                ))}
              </>)}
            </div>
          </div>
        </div>
      )}
      {timePickerOpen&&(
        <div className="absolute inset-0 z-[105] flex items-center justify-center bg-black/50 rounded-t-3xl"
          onClick={()=>setTPOpen(false)}>
          <div className="bg-white rounded-3xl mx-6 w-full max-w-xs shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-5 pb-3">
              <span className="text-base font-bold text-gray-800">{tr('fieldStartTime')}</span>
              <button onClick={()=>setTPOpen(false)}
                className="px-4 py-1.5 bg-[var(--c-primary)] text-white text-sm font-bold rounded-full">{tr('taskModalDone')}</button>
            </div>
            {(()=>{
              const [hStr,mStr]=startTime.split(':');
              const normM=String(Math.min(55,Math.round((parseInt(mStr)||0)/5)*5)).padStart(2,'0');
              return(
                <>
                  <div className="flex items-center justify-center gap-2 px-5 pb-3 pt-2">
                    <PickerCol items={HOURS} value={hStr} displayValue={hStr} keyboardMax={23} onChange={v=>setST(`${v}:${mStr}`)}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitHour')}</span>
                    <PickerCol items={MINS} value={normM} displayValue={mStr} keyboardMax={59} onChange={v=>setST(`${hStr}:${v}`)}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitMin')}</span>
                  </div>
                  <div className="flex justify-center gap-3 pb-6">
                    {['00','15','30','45'].map(m=>(
                      <button key={m} onClick={()=>setST(`${hStr}:${m}`)}
                        className={`w-14 py-1.5 rounded-full text-sm font-bold transition-colors ${normM===m?'text-white':'text-[var(--c-primary)] bg-gray-50'}`}
                        style={normM===m?{background:'var(--c-primary)'}:{}}>
                        {m}
                      </button>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
      {custDurOpen&&(
        <div className="absolute inset-0 z-[105] flex items-center justify-center bg-black/50 rounded-t-3xl"
          onClick={()=>setCDurOpen(false)}>
          <div className="bg-white rounded-3xl mx-6 w-full max-w-xs shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-5 pb-3">
              <span className="text-base font-bold text-gray-800">{tr('fieldDuration')}</span>
              <button onClick={()=>{setDur(Math.max(1,custDurMin));setCDurOpen(false);}}
                className="px-4 py-1.5 bg-[var(--c-primary)] text-white text-sm font-bold rounded-full">{tr('setButton')}</button>
            </div>
            {(()=>{
              const hStr=String(Math.floor(custDurMin/60)).padStart(2,'0');
              const mStr=String(custDurMin%60).padStart(2,'0');
              const normM=String(Math.min(55,Math.round((custDurMin%60)/5)*5)).padStart(2,'0');
              return(
                <>
                  <div className="flex items-center justify-center gap-2 px-5 pb-3 pt-2">
                    <PickerCol items={HOURS} value={hStr} displayValue={hStr} keyboardMax={23}
                      onChange={v=>setCDurMin(parseInt(v)*60+(custDurMin%60))}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitHour')}</span>
                    <PickerCol items={MINS} value={normM} displayValue={mStr} keyboardMax={59}
                      onChange={v=>setCDurMin(Math.floor(custDurMin/60)*60+parseInt(v))}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitMin')}</span>
                  </div>
                  <div className="flex justify-center gap-3 pb-6">
                    {['00','15','30','45'].map(m=>(
                      <button key={m} onClick={()=>setCDurMin(Math.floor(custDurMin/60)*60+parseInt(m))}
                        className={`w-14 py-1.5 rounded-full text-sm font-bold transition-colors ${normM===m?'text-white':'text-[var(--c-primary)] bg-gray-50'}`}
                        style={normM===m?{background:'var(--c-primary)'}:{}}>
                        {m}
                      </button>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
      {custNotifOpen&&(
        <div className="absolute inset-0 z-[105] flex items-center justify-center bg-black/50 rounded-t-3xl"
          onClick={()=>setCNOpen(false)}>
          <div className="bg-white rounded-3xl mx-6 w-full max-w-xs shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-5 pb-3">
              <span className="text-base font-bold text-gray-800">{tr('fieldAlert')}</span>
              <button onClick={addCustNotif}
                className="px-4 py-1.5 bg-[var(--c-primary)] text-white text-sm font-bold rounded-full">{tr('addButton')}</button>
            </div>
            {(()=>{
              const hStr=String(Math.floor(custNotifMin/60)).padStart(2,'0');
              const mStr=String(custNotifMin%60).padStart(2,'0');
              const normM=String(Math.min(55,Math.round((custNotifMin%60)/5)*5)).padStart(2,'0');
              return(
                <>
                  <div className="flex items-center justify-center gap-2 px-5 pb-3 pt-2">
                    <PickerCol items={HOURS} value={hStr} displayValue={hStr} keyboardMax={23}
                      onChange={v=>setCNMin(parseInt(v)*60+(custNotifMin%60))}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitHour')}</span>
                    <PickerCol items={MINS} value={normM} displayValue={mStr} keyboardMax={59}
                      onChange={v=>setCNMin(Math.floor(custNotifMin/60)*60+parseInt(v))}/>
                    <span className="text-base font-medium text-gray-500 w-5 text-center">{tr('timeUnitMin')}</span>
                  </div>
                  <div className="flex justify-center gap-3 pb-6">
                    {['00','15','30','45'].map(m=>(
                      <button key={m} onClick={()=>setCNMin(Math.floor(custNotifMin/60)*60+parseInt(m))}
                        className={`w-14 py-1.5 rounded-full text-sm font-bold transition-colors ${normM===m?'text-white':'text-[var(--c-primary)] bg-gray-50'}`}
                        style={normM===m?{background:'var(--c-primary)'}:{}}>
                        {m}
                      </button>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
      {showDiscard&&(
        <div className="absolute inset-0 z-[110] flex items-center justify-center px-6" onClick={e=>e.stopPropagation()}>
          <div className="bg-white rounded-2xl p-5 shadow-xl w-full max-w-xs">
            <h3 className="text-base font-bold text-gray-900 mb-1">{tr('discardConfirmTitle')}</h3>
            <p className="text-sm text-gray-500 mb-5">{tr('discardConfirmBody')}</p>
            <div className="flex gap-3">
              <button onClick={()=>setShowDiscard(false)}
                className="flex-1 py-2.5 bg-gray-100 text-gray-900 rounded-xl text-sm font-semibold">{tr('cancelButton')}</button>
              <button onClick={()=>{setShowDiscard(false);onClose();}}
                className="flex-1 py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold">{tr('discardButton')}</button>
            </div>
          </div>
        </div>
      )}
      {tagNavConfirm&&(
        <div className="absolute inset-0 z-[110] flex items-center justify-center px-6" onClick={e=>e.stopPropagation()}>
          <div className="bg-white rounded-2xl p-5 shadow-xl w-full max-w-xs">
            <h3 className="text-base font-bold text-gray-900 mb-1">{tr('saveBeforeMoveTitle')}</h3>
            <p className="text-sm text-gray-500 mb-5">{tr('saveBeforeMoveBody')}</p>
            <div className="flex flex-col gap-2">
              <button onClick={()=>{setTagNavConfirm(false);save();onOpenTagSettings?.();}} disabled={!name.trim()}
                className={`py-2.5 rounded-xl text-sm font-semibold ${name.trim()?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-300 cursor-not-allowed'}`}>{tr('saveAndMoveButton')}</button>
              <button onClick={()=>{setTagNavConfirm(false);onOpenTagSettings?.();}}
                className="py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold">{tr('discardAndMoveButton')}</button>
              <button onClick={()=>setTagNavConfirm(false)}
                className="py-2.5 bg-gray-100 text-gray-900 rounded-xl text-sm font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}
      {modalProPrompt&&<ProGateSheet onClose={()=>setModalProPrompt(null)} feature={modalProPrompt}
        onView={onOpenPro?()=>{setModalProPrompt(null);flushAndClose();onOpenPro?.();}:undefined}/>}
      {deleteConfirm&&(
        <div className="absolute inset-0 z-[110] flex items-center justify-center px-6" onClick={e=>e.stopPropagation()}>
          <div className="bg-white rounded-2xl p-5 shadow-xl w-full max-w-xs">
            <h3 className="text-base font-bold text-gray-900 mb-1">{tr('deleteTaskConfirmTitle')}</h3>
            <p className="text-sm text-gray-500 mb-5">{tr('deleteTaskConfirmBody')}</p>
            <div className="flex flex-col gap-2">
              {task?.recurrence?(<>
                <button onClick={()=>{onDelete?.('one');onClose();}}
                  className="py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold">{tr('deleteThisOccurrenceButton')}</button>
                <button onClick={()=>{onDelete?.('all');onClose();}}
                  className="py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold">{tr('deleteAllOccurrencesButton')}</button>
              </>):(
                <button onClick={()=>{onDelete?.('one');onClose();}}
                  className="py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold">{tr('deleteTaskButton')}</button>
              )}
              <button onClick={()=>setDeleteConfirm(false)}
                className="py-2.5 bg-gray-100 text-gray-900 rounded-xl text-sm font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── TaskCard ──────────────────────────────────────────────────────────────────

function TaskCard({task,onToggle,onEdit,globalTags,onSubtaskToggle,tabName,iconDelta=0,followUpSourceName}:{task:Task;onToggle:()=>void;onEdit:()=>void;globalTags:TagDef[];onSubtaskToggle?:(subtaskId:string)=>void;tabName?:string;iconDelta?:number;followUpSourceName?:string;}) {
  const [openPanel,setOpenPanel] = useState<'subtask'|'memo'|null>(null);
  const {language} = useI18n();
  const endTime = (task.startTime&&(task.duration??0)>0) ? fromMin(toMin(task.startTime)+(task.duration??0)) : null;
  const subtasks = task.subtasks??[];
  const doneCount = subtasks.filter(s=>s.completed).length;
  const hasIcons = subtasks.length>0;
  const firstTagColor = (task.tags??[]).map(n=>globalTags.find(t=>t.name===n)?.color).find(Boolean);
  return (
    <div className={`group relative bg-white rounded-2xl border border-gray-100 px-3 py-2.5 lg:px-4 lg:py-3 overflow-hidden lg:transition-shadow lg:hover:shadow-md lg:hover:border-gray-200 ${task.completed?'opacity-50':''}`} style={{boxShadow:'0 4px 12px rgba(0,0,0,0.06)'}}
      onClick={onEdit}>
      {firstTagColor&&<div className="absolute left-0 top-0 bottom-0 w-1.5" style={{background:firstTagColor}}/>}
      <div className="flex items-center gap-2.5">
        <div className="flex-1 min-w-0">
          {task.startTime&&(
            <p className="text-[11px] lg:text-xs text-gray-400 lg:text-gray-500 lg:font-medium leading-none mb-0.5 flex items-center gap-1.5">
              <span>{task.startTime}{endTime?`〜${endTime}`:''}{task.recurrence&&<AppIcons.repeat size={11} className="ml-1 inline-block align-middle"/>}</span>
              {tabName&&<span className="bg-gray-100 text-gray-500 rounded px-1 py-px text-[10px] font-medium leading-none">{tabName}</span>}
            </p>
          )}
          <p className={`text-[15px] font-semibold leading-snug ${task.completed?'line-through text-gray-400':'text-gray-900'}`}>{task.name}</p>
          {followUpSourceName&&(
            <p className="text-[11px] text-gray-400 mt-1 flex items-center gap-1 truncate">
              <AppIcons.link size={10+iconDelta} className="shrink-0"/><span className="truncate">{followUpSourceName}</span>
            </p>
          )}
          {(task.tags??[]).length>0&&(
            <div className="flex flex-wrap gap-1 mt-1">
              {(task.tags??[]).map(tag=>{
                const td=globalTags.find(t=>t.name===tag);
                return (
                  <span key={tag} style={td?{backgroundColor:td.color,color:getTagTextColor(td.color)}:{}}
                    className={`text-[10px] px-1.5 py-0.5 rounded-full ${td?'':'bg-gray-100 text-gray-500'}`}>{tag}</span>
                );
              })}
            </div>
          )}
          {task.deadlineAt&&!task.completed&&(
            <p className={`text-[11px] font-semibold mt-1 flex items-center gap-1 ${deadlineLabelColor(task.deadlineAt)}`}>
              <AppIcons.deadline size={10+iconDelta}/>{deadlineRemainLabel(task.deadlineAt,language)}
            </p>
          )}
          {task.address&&(
            <p className="text-[11px] text-gray-400 mt-1 flex items-center gap-1 truncate">
              <AppIcons.location size={10+iconDelta} className="shrink-0"/><span className="truncate">{task.address}</span>
            </p>
          )}
          {task.memo&&(
            <>
              <button onClick={e=>{e.stopPropagation();setOpenPanel(p=>p==='memo'?null:'memo');}}
                className="text-[11px] text-gray-400 mt-1 flex items-center gap-1.5 w-full text-left min-w-0">
                <AppIcons.task size={20+iconDelta} className="shrink-0 text-gray-500"/><span className="truncate">{task.memo}</span>
              </button>
              {openPanel==='memo'&&(
                <div className="mt-1.5 pb-0.5" onClick={e=>e.stopPropagation()}>
                  <p className="text-xs text-gray-600 whitespace-pre-wrap">{task.memo}</p>
                </div>
              )}
            </>
          )}
          {hasIcons&&(
            <div className="flex items-center gap-2 mt-2">
              {subtasks.length>0&&(
                <button onClick={e=>{e.stopPropagation();setOpenPanel(p=>p==='subtask'?null:'subtask');}}
                  className="inline-flex items-center gap-2 bg-gray-100 rounded-2xl px-3 active:bg-gray-200"
                  style={{height:'32px'}}>
                  <AppIcons.checkSquare size={13} className="text-gray-500"/>
                  <span className="text-xs font-semibold text-gray-600">{doneCount}/{subtasks.length}</span>
                  <span style={openPanel==='subtask'?{transform:'rotate(90deg)',transition:'transform 0.15s',display:'inline-flex'}:{transition:'transform 0.15s',display:'inline-flex'}}><AppIcons.caretRight size={12} className="text-gray-400"/></span>
                </button>
              )}
            </div>
          )}
        </div>
        {/* PC版: ホバーで編集アイコンを表示（カード全体のonClickと同じonEditを呼ぶだけの
            視覚的な手がかり）。横幅だけを0⇔7で開閉するため、measuredHが見る縦の高さには
            一切影響しない（FreeTimeCardの追加ボタンと違い、こちらは行の中の通常要素として
            置けるので、絶対配置にする必要がない） */}
        <button onClick={e=>{e.stopPropagation();onEdit();}}
          className="hidden lg:flex items-center justify-center shrink-0 w-0 opacity-0 overflow-hidden group-hover:w-7 group-hover:opacity-100 transition-all duration-150 text-gray-300 hover:!text-gray-500">
          <AppIcons.pencil size={14}/>
        </button>
        {task.noComplete ? (
          <div className="w-9 h-9 -m-1.5 shrink-0 flex items-center justify-center">
            <span className="w-2.5 h-2.5 rounded-full bg-gray-300"/>
          </div>
        ) : (
          <button onClick={e=>{e.stopPropagation();onToggle();}}
            className="w-9 h-9 -m-1.5 shrink-0 flex items-center justify-center">
            <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors lg:hover:border-gray-400 ${task.completed?'border-[var(--c-primary)] bg-[var(--c-primary)]':'border-gray-300'}`}>
              {task.completed&&<span className="text-white text-[10px] font-bold leading-none">✓</span>}
            </span>
          </button>
        )}
      </div>
      {openPanel==='subtask'&&subtasks.length>0&&(
        <div className="mt-2 space-y-1.5 pb-0.5" onClick={e=>e.stopPropagation()}>
          {subtasks.map(st=>(
            <div key={st.id} className="flex items-center gap-2">
              <button onClick={e=>{e.stopPropagation();onSubtaskToggle?.(st.id);}}
                className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 ${st.completed?'bg-[var(--c-primary)] border-[var(--c-primary)]':'border-gray-300'}`}>
                {st.completed&&<span className="text-white text-[8px] font-bold leading-none">✓</span>}
              </button>
              <span className={`text-xs ${st.completed?'line-through text-gray-400':'text-gray-700'}`}>{st.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── FreeTimeCard ──────────────────────────────────────────────────────────────

function FreeTimeCard({slot,fits,moreCount=0,height,onDragStart,onMoreClick,measureRef,outerRef,iconDelta=0}:{
  slot:FreeSlot;fits:Task[];moreCount?:number;height:number;
  onDragStart:(t:Task,x:number,y:number)=>void;
  onMoreClick?:()=>void;
  measureRef?:(el:HTMLDivElement|null)=>void;
  outerRef?:(el:HTMLDivElement|null)=>void;
  iconDelta?:number;
}) {
  const [pressingId,setPressingId] = useState<string|null>(null);
  const lpTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const lpStart = useRef<{x:number;y:number}|null>(null);
  const didDrag = useRef(false);
  const {tr} = useI18n();

  const startLP=(task:Task,e:React.TouchEvent)=>{
    const touch=e.touches[0];
    lpStart.current={x:touch.clientX,y:touch.clientY};
    setPressingId(task.id);
    lpTimer.current=setTimeout(()=>{
      navigator.vibrate?.(40);
      setPressingId(null);
      didDrag.current=true;
      onDragStart(task,touch.clientX,touch.clientY);
    },500);
  };
  const cancelLP=()=>{
    if(lpTimer.current){clearTimeout(lpTimer.current);lpTimer.current=null;}
    lpStart.current=null;
    setPressingId(null);
  };
  const moveLP=(e:React.TouchEvent)=>{
    if(!lpStart.current) return;
    const touch=e.touches[0];
    if(Math.abs(touch.clientX-lpStart.current.x)>12||Math.abs(touch.clientY-lpStart.current.y)>12) cancelLP();
  };

  // マウス操作（デスクトップ）向けドラッグ開始。長押しタイマーは不要で、ボタンを押したまま
  // 5px以上動いた時点でドラッグとみなす（タップ/クリックとの判定はこの移動量だけで区別する）
  const mouseStart=useRef<{x:number;y:number;task:Task}|null>(null);
  const mouseArmed=useRef(false);
  useEffect(()=>{
    const onMove=(e:MouseEvent)=>{
      if(!mouseStart.current||mouseArmed.current) return;
      if(Math.abs(e.clientX-mouseStart.current.x)>5||Math.abs(e.clientY-mouseStart.current.y)>5){
        mouseArmed.current=true;
        didDrag.current=true;
        onDragStart(mouseStart.current.task,e.clientX,e.clientY);
      }
    };
    const onUp=()=>{ mouseStart.current=null; mouseArmed.current=false; };
    document.addEventListener('mousemove',onMove);
    document.addEventListener('mouseup',onUp);
    return ()=>{ document.removeEventListener('mousemove',onMove); document.removeEventListener('mouseup',onUp); };
  },[onDragStart]);
  const startMouseLP=(task:Task,e:React.MouseEvent)=>{ mouseStart.current={x:e.clientX,y:e.clientY,task}; mouseArmed.current=false; };

  const h=Math.floor(slot.min/60), m=slot.min%60;
  return (
    <div ref={outerRef} className="bg-gray-50 rounded-2xl px-3 pt-3 pb-3 flex flex-col border border-gray-100" style={{minHeight:`${height}px`}} data-tour="free-time-card">
      {/* 実測はこの内側のcontentRefで行う（外側のminHeightに引きずられると、一度でも見積りが
          過大になった時に測定値がその過大なサイズで固定されてしまい、あとで縮まなくなる不具合が
          あったため。ここは中身の自然な高さだけを反映する） */}
      <div ref={measureRef}>
        <div className="flex items-center gap-1 mb-1">
          <AppIcons.freeTime size={12+iconDelta} className="text-gray-400"/>
          <span className="text-xs text-gray-400 font-medium">{tr('freeTimeRange').replace('{start}',slot.start).replace('{end}',slot.end)}</span>
        </div>
        <p className="font-medium text-gray-600 leading-none">
          {h>0&&<><span className="text-lg">{h}</span><span className="text-xs ml-0.5">{tr('durUnitHour')}</span></>}
          {m>0&&<><span className="text-lg ml-1">{m}</span><span className="text-xs ml-0.5">{tr('durUnitMin')}</span></>}
        </p>
        {(fits.length>0||moreCount>0)&&(
          <div className="flex flex-wrap gap-1.5 mt-2">
            {fits.map(t=>(
              <button key={t.id}
                onClick={()=>{if(didDrag.current){didDrag.current=false;return;}onMoreClick?.();}}
                onTouchStart={e=>startLP(t,e)}
                onTouchEnd={cancelLP}
                onTouchMove={moveLP}
                onMouseDown={e=>startMouseLP(t,e)}
                data-tour="tour-draggable"
                className={`inline-flex items-center justify-center gap-1 min-w-12 bg-gray-100 rounded-full px-2.5 py-1 text-xs font-medium text-gray-500 select-none transition-transform${pressingId===t.id?' scale-95':''}`}>
                {t.followUpSourceId&&<AppIcons.link size={10+iconDelta} className="text-gray-400"/>}
                {t.deadlineAt&&<AppIcons.deadline size={10+iconDelta} className={deadlineLabelColor(t.deadlineAt)}/>}
                <span>{t.name}</span>
              </button>
            ))}
            {moreCount>0&&(
              <button onClick={onMoreClick}
                className="inline-flex items-center bg-gray-100 rounded-full px-2.5 py-1 text-xs font-medium text-gray-400 select-none active:bg-gray-200">
                {tr('moreCountChip').replace('{n}',String(moreCount))}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── CompactTaskCard ───────────────────────────────────────────────────────────

function CompactTaskCard({task,onToggle,onEdit}:{task:Task;onToggle:()=>void;onEdit:()=>void;}) {
  return (
    <div
      className={`h-full bg-white rounded-xl border border-gray-100 shadow-sm p-2 flex flex-col justify-between overflow-hidden${task.completed?' opacity-50':''}`}
      onClick={onEdit}>
      <div className="flex items-center justify-between gap-0.5">
        <button onClick={e=>{e.stopPropagation();onToggle();}}
          className={`w-5 h-5 rounded-full border-2 shrink-0 flex items-center justify-center transition-colors${task.completed?' border-[var(--c-primary)] bg-[var(--c-primary)]':' border-gray-300'}`}>
          {task.completed&&<span className="text-white text-[8px] font-bold leading-none">✓</span>}
        </button>
      </div>
      <p className={`text-[10px] font-semibold leading-tight mt-1${task.completed?' line-through text-gray-400':' text-gray-800'}`}
        style={{display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical',overflow:'hidden'} as React.CSSProperties}>
        {task.name}
      </p>
    </div>
  );
}


// ── MultiDayColumn（PC版・複数日表示の1カラム） ─────────────────────────────────
// 既存の Timeline（絶対配置・anchors補間・ResizeObserver等の複雑な詰めレイアウト）は
// 1カラムあたりの横幅が狭い複数日表示にはそのまま流用せず、縦積みの単純なリストで
// 代替する。空き時間カードの内容見積り・アイコンカプセル連結等は意図的に持たず、
// 「概観してタップで編集」に絞った軽量な表示にしてある。
// 日またぎドラッグ&ドロップ（行をmousedown→別カラムへドロップで日付を変更）のみ対応。
// 時刻は変更しない（startTimeは維持したままdateだけ差し替える、単一インスタンス操作）。
// 複数選択（selectMode）中は行クリックが編集ではなく選択トグルになり、誤操作防止のためドラッグも無効化する
function MultiDayColumn({date,label,isToday,tasks,wakeTime,sleepTime,onEdit,onAdd,onDragStart,dragTaskId,isDragOver,selectMode,selectedIds,onToggleSelect,onSetDuration,compact=false}:{
  date:string;label:string;isToday:boolean;tasks:Task[];wakeTime:string;sleepTime:string;
  onEdit:(t:Task)=>void;onAdd:()=>void;onDragStart:(t:Task,e:React.MouseEvent)=>void;dragTaskId?:string;isDragOver?:boolean;
  selectMode?:boolean;selectedIds?:Set<string>;onToggleSelect?:(id:string)=>void;
  onSetDuration?:(t:Task,e:React.MouseEvent)=>void;
  compact?:boolean;
}){
  const {tr,language} = useI18n();
  const dayTasks = tasks.filter(t=>!t.isLater&&t.date===date&&t.startTime)
    .sort((a,b)=>toMin(a.startTime!)-toMin(b.startTime!));
  // compact(7日表示)は3日表示より列幅を狭め・アイコン/余白を切り詰めて装飾を減らし、
  // 横スクロールが起きにくくする。タスク名の文字サイズ(text-sm)だけは縮めない
  // （「文字の読みやすさ優先、横スクロールは許容してよい」という既存の優先順位に従う）
  const iconSize=compact?12:14;
  return (
    // isDragOver時の背景は`bg-[var(--c-primary)]/5`のようなTailwindの不透明度修飾子では効かない
    // （--c-primaryが単なるhex文字列のため、Tailwindがアルファチャンネルを合成できず透明なまま
    // になる不具合を実機確認済み）。globals.cssの他箇所と同じcolor-mix()をinline styleで使う
    <div data-mdcol={date}
      className={`${compact?'flex-[1_0_170px]':'flex-[1_0_240px]'} border-r border-gray-100 last:border-r-0 flex flex-col h-full transition-colors`}
      style={isDragOver?{background:'color-mix(in srgb, var(--c-primary) 6%, white)'}:undefined}>
      <div className={`flex items-center justify-between border-b border-gray-100 shrink-0 ${compact?'px-2 py-1.5':'px-3 py-2.5'}`}>
        <span className={`text-sm font-bold ${isToday?'text-[var(--c-primary)]':'text-gray-900'}`}>{label}</span>
        <button onClick={onAdd} className="w-6 h-6 flex items-center justify-center text-gray-400 active:text-gray-600">
          <AppIcons.plus size={compact?14:16}/>
        </button>
      </div>
      <div className={`flex-1 overflow-y-auto ${compact?'px-1.5 py-1.5':'px-2 py-2'}`}>
        <div className={`flex items-center gap-2 px-2 ${compact?'py-1':'py-1.5'}`}>
          <AppIcons.wake size={iconSize} className="text-gray-400 shrink-0"/>
          <span className="text-xs text-gray-400 w-10 shrink-0">{wakeTime}</span>
          {!compact&&<span className="text-xs font-medium text-gray-600 truncate">{tr('timelineWake')}</span>}
        </div>
        {dayTasks.map(t=>{
          const Icon=getTaskIcon(t.icon);
          const isDragging=dragTaskId===t.id;
          const isSelected=!!selectedIds?.has(t.id);
          return (
          <button key={t.id} data-mdrow={t.id}
            onClick={()=>selectMode?onToggleSelect?.(t.id):onEdit(t)}
            onMouseDown={selectMode?undefined:e=>onDragStart(t,e)}
            className={`w-full flex items-center gap-2 px-2 rounded-lg text-left select-none ${compact?'py-1.5':'py-2'} ${selectMode?'':'hover:bg-gray-50 cursor-grab'}`}
            style={{opacity:isDragging?0.3:1,background:isSelected?'color-mix(in srgb, var(--c-primary) 10%, white)':undefined}}>
            {selectMode&&(
              <span className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${isSelected?'border-[var(--c-primary)] bg-[var(--c-primary)]':'border-gray-300'}`}>
                {isSelected&&<span className="w-1.5 h-1.5 rounded-full bg-white"/>}
              </span>
            )}
            {selectMode?(
              <span className="text-xs text-gray-400 w-12 shrink-0 leading-tight">{t.startTime}</span>
            ):(
              <span className="text-xs text-gray-400 w-12 shrink-0 leading-tight hover:text-[var(--c-primary)] hover:underline"
                onClick={e=>{e.stopPropagation();onSetDuration?.(t,e);}}>
                {t.startTime}
                {!compact&&(t.duration??0)>0&&<><br/>{durLabel(t.duration??0,language)}</>}
              </span>
            )}
            <Icon size={iconSize} className="text-gray-400 shrink-0"/>
            <span className={`flex-1 text-sm truncate ${t.completed?'text-gray-400 line-through':'text-gray-800'}`}>{t.name}</span>
          </button>
          );
        })}
        {dayTasks.length===0&&(
          <p className="text-xs text-gray-300 text-center py-6">—</p>
        )}
        <div className={`flex items-center gap-2 px-2 ${compact?'py-1':'py-1.5'}`}>
          <AppIcons.sleep size={iconSize} className="text-gray-400 shrink-0"/>
          <span className="text-xs text-gray-400 w-10 shrink-0">{sleepTime}</span>
          {!compact&&<span className="text-xs font-medium text-gray-600 truncate">{tr('timelineSleep')}</span>}
        </div>
      </div>
    </div>
  );
}

// ── Timeline ──────────────────────────────────────────────────────────────────

function Timeline({date,tasks,later,settings,now,onToggle,onEdit,onEditIconSheet,onAddAtTime,onDragStart,dragTaskId,yToTimeRef,layoutYRef,globalTags,todayHistory,onSubtaskToggle,lifePatterns=[],patternOverrides={},onPickColor,onEditTime,onOpenLater,customTabs=[],onViewFollowUp}:{
  date:string;tasks:Task[];later:Task[];settings:Settings;now:string;
  onToggle:(id:string)=>void;onEdit:(t:Task)=>void;onEditIconSheet:(t:Task)=>void;
  onAddAtTime:(time:string)=>void;
  onDragStart:(t:Task,x:number,y:number)=>void;dragTaskId?:string;
  yToTimeRef:React.MutableRefObject<((clientY:number)=>string)|null>;
  layoutYRef:React.MutableRefObject<((min:number)=>number)|null>;
  globalTags:TagDef[];
  todayHistory?:{taskNames:string[]};
  onSubtaskToggle:(taskId:string,subtaskId:string)=>void;
  lifePatterns?:LifePattern[];
  onPickColor?:(target:'wake'|'sleep')=>void;
  onEditTime?:(target:'wake'|'sleep')=>void;
  onOpenLater?:()=>void;
  patternOverrides?:Record<string,string>;
  customTabs?:CustomTab[];
  onViewFollowUp?:(t:Task)=>void;
}) {
  const [pressingId,setPressingId] = useState<string|null>(null);
  const [historyOpen,setHistoryOpen] = useState(false);
  const [measuredH,setMeasuredH] = useState<Record<string,number>>({});
  const containerRef = useRef<HTMLDivElement>(null);
  const roRef = useRef<ResizeObserver|null>(null);
  const {tr} = useI18n();
  const iconDelta = FONT_SIZE_ICON_DELTA[settings.fontSize??'standard'];
  // 経過確認フォローアップタスクを時間指定してタイムライン上のカードをタップした時は、
  // 通常のTaskModal（タグ・サブタスク等まで持つフルの編集画面）ではなく、専用の
  // FollowUpViewModal（フォローアップタスク名＋元タスク名＋完了ボタンのみの最小構成）を開く
  const handleEdit=(t:Task)=>{ if(t.followUpSourceId&&onViewFollowUp){ onViewFollowUp(t); } else { onEdit(t); } };
  // measuredH/freeChromeRefのキーは日付を含めること（重要・過去の不具合）: Timelineはdateが変わっても
  // 再マウントされない（<Timeline>にkeyを付けていない）ため、キーが単なる時刻文字列（"09:30"等）だと
  // 別の日の同じ時刻のタスク/空き時間カードの実測値を誤って使い回してしまい、日によって内容の高さが
  // 違う場合にカードの重なりが発生する。必ずこのヘルパー経由で日付付きキーを使うこと（空き時間カード用）
  const gkFree=(t:string)=>`${date}-free-${t}`;
  // 空き時間カードの外枠(padding+border)の高さ。measuredH['free-*']は内側のcontentのみの高さなので、
  // 積み上げ計算で外枠込みの実際の高さに戻すために使う。フォントサイズやborder幅の環境差（実機WebKit等）
  // で固定px値だと合わないことがあったため、outerRefでマウント時に実際のcomputed styleから算出する
  const freeChromeRef = useRef<Record<string,number>>({});
  if (roRef.current===null) {
    roRef.current = new ResizeObserver(entries=>{
      setMeasuredH(prev=>{
        const next={...prev}; let changed=false;
        for(const e of entries){
          const k=(e.target as HTMLElement).dataset.gk; if(!k) continue;
          const h=Math.ceil(e.borderBoxSize?.[0]?.blockSize??e.contentRect.height);
          if(next[k]!==h){next[k]=h;changed=true;}
        }
        return changed?next:prev;
      });
    });
  }
  useEffect(()=>()=>{roRef.current?.disconnect();},[]);
  const lpTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const startLP=(task:Task,e:React.TouchEvent)=>{
    const touch=e.touches[0];
    setPressingId(task.id);
    lpTimer.current=setTimeout(()=>{
      navigator.vibrate?.(40);
      setPressingId(null);
      onDragStart(task,touch.clientX,touch.clientY);
    },500);
  };
  const cancelLP=()=>{
    if(lpTimer.current){clearTimeout(lpTimer.current);lpTimer.current=null;}
    setPressingId(null);
  };
  // マウス操作向け: FreeTimeCardと同じ、5px以上動いたらドラッグ開始とみなす方式
  const mouseStart=useRef<{x:number;y:number;task:Task}|null>(null);
  const mouseArmed=useRef(false);
  useEffect(()=>{
    const onMove=(e:MouseEvent)=>{
      if(!mouseStart.current||mouseArmed.current) return;
      if(Math.abs(e.clientX-mouseStart.current.x)>5||Math.abs(e.clientY-mouseStart.current.y)>5){
        mouseArmed.current=true;
        setPressingId(null);
        onDragStart(mouseStart.current.task,e.clientX,e.clientY);
      }
    };
    const onUp=()=>{ mouseStart.current=null; mouseArmed.current=false; };
    document.addEventListener('mousemove',onMove);
    document.addEventListener('mouseup',onUp);
    return ()=>{ document.removeEventListener('mousemove',onMove); document.removeEventListener('mouseup',onUp); };
  },[onDragStart]);
  const startMouseLP=(task:Task,e:React.MouseEvent)=>{ mouseStart.current={x:e.clientX,y:e.clientY,task}; mouseArmed.current=false; };
  const wakeMin=toMin(settings.wakeTime),sleepMin=toMin(settings.sleepTime);
  // When sleep < wake (midnight-crossing), treat sleep as next-day for layout math
  const sleepMinEff=sleepMin<wakeMin?sleepMin+1440:sleepMin;
  const adjM=(t:string)=>{const m=toMin(t);return m<wakeMin?m+1440:m;};
  const nowMin=toMin(now);

  const dayTasks=tasks.filter(t=>t.date===date&&!t.isLater&&t.startTime).sort((a,b)=>toMin(a.startTime!)-toMin(b.startTime!));
  const freeCardMinMin=settings.freeCardMinMin??120;
  const freeSlots=(settings.showFreeCard===false)?[]:calcFreeSlots(tasks,date,settings).filter(sl=>sl.min>=freeCardMinMin);
  const laterPool=later.filter(t=>!t.completed);
  // 「あとでやる」が多いと空き時間カードが際限なく巨大化するため、表示は先頭8件までにし、
  // 残りは「+N件」の非インタラクティブなチップでまとめる（全件は「あとでやる」タブで見られる）
  const FREE_CARD_MAX_CHIPS=8;
  const laterPoolMoreCount=Math.max(0,laterPool.length-FREE_CARD_MAX_CHIPS);
  const laterPoolVisible=laterPool.slice(0,FREE_CARD_MAX_CHIPS);
  // calcFreeContentHの見積りにも「+N件」チップぶんの幅を反映させるため、見積り専用の疑似チップを足したリストを使う
  const laterPoolForEstimate:Task[]=laterPoolMoreCount>0?[...laterPoolVisible,{name:`+${laterPoolMoreCount}件`} as Task]:laterPoolVisible;

  const MIN_CARD_H = 60;
  const WAKE_CARD_H=52, SLEEP_CARD_H=52;
  const DUP_LABEL_H=24;
  const COLS=5, ROW_GAP=6;

  // 未測定（このタスクをこの日付・時刻の組み合わせで初めて描画する）状態でのカード高さの見積り。
  // 単純にMIN_CARD_H固定だと、サブタスク・メモ・タグ行を持つタスクは実際の高さより大幅に低く
  // 見積もられ、ResizeObserverが実測して補正するまでの一瞬、後続のカード（空き時間・次のタスク）
  // と重なって見える不具合があった（日付変更でタスクを別日に移動した直後などに発生）。
  // calcFreeContentHと同じ「実測優先・見積りはフォールバック」の考え方で、タスクの内容に応じて
  // 見積り自体をMIN_CARD_Hより底上げする。
  const estimateTaskH=(t:Task):number=>{
    let h=MIN_CARD_H;
    if(t.deadlineAt&&!t.completed) h+=18;
    if((t.tags??[]).length>0) h+=20;
    if(t.address) h+=16;
    if(t.followUpSourceId) h+=16;
    if(t.memo) h+=16;
    if((t.subtasks??[]).length>0) h+=40;
    return h;
  };

  const groupStackH=(g:{tasks:Task[];h:number;startTime:string}):number=>{
    if(g.tasks.length===1) return Math.max(measuredH[g.tasks[0].id]??g.h,56);
    const CAPSULE_H=56,GAP=16;
    const heights=g.tasks.map(t=>Math.max(measuredH[t.id]??estimateTaskH(t),CAPSULE_H));
    return heights.reduce((a,h)=>a+h,0)+(g.tasks.length-1)*GAP;
  };
  const groupIconTop=(g:{tasks:Task[]}):number=>g.tasks.length>1?DUP_LABEL_H:0;

  type TaskGroupData={startTime:string;tasks:Task[];rows:number;h:number};
  const tasksByTime=new Map<string,Task[]>();
  for(const t of dayTasks){
    if(!tasksByTime.has(t.startTime!)) tasksByTime.set(t.startTime!,[]);
    tasksByTime.get(t.startTime!)!.push(t);
  }
  const taskGroupList:TaskGroupData[]=[...tasksByTime.entries()]
    .sort((a,b)=>toMin(a[0])-toMin(b[0]))
    .map(([startTime,tasks])=>{
      const rows=Math.ceil(tasks.length/COLS);
      const h=tasks.length===1
        ?(measuredH[tasks[0].id]??estimateTaskH(tasks[0]))
        :tasks.reduce((sum,t)=>sum+Math.max(measuredH[t.id]??estimateTaskH(t),56),0)+(tasks.length-1)*16+DUP_LABEL_H;
      return {startTime,tasks,rows,h};
    });

  // Simulate chip wrapping to get accurate content height.
  // CARD_LEFT=108, p-4*2=32 → inner width = screenWidth - 140
  const calcFreeContentH=(tasks:Task[]):number=>{
    const PAD=12;    // py-3 (top and bottom)
    const ICON_H=16; // header row height
    const ICON_MB=4; // mb-1 after header
    const DUR_H=28;  // duration text (text-xl, leading-none)
    const CHIP_MT=8; // mt-2 before chips section
    const CHIP_H=24; const ROW_GAP=6; const GAP_X=6;
    const base=PAD*2+ICON_H+ICON_MB+DUR_H; // 72px — no mb on duration, no chips div
    if(tasks.length===0) return base;
    const innerW=(typeof window!=='undefined'?window.innerWidth:375)-108-32;
    // 全角文字（日本語）は半角の倍近い幅になるため、文字種で重みを変える
    const textW=(s:string)=>{
      let w=0;
      for(const ch of s) w+=/[　-鿿＀-￯]/.test(ch)?14:7;
      return w;
    };
    let rows=1,rowW=0;
    for(const t of tasks){
      // min-w-12(48px)をJSX側に付けた分、幅の見積りもチップの最小幅に合わせる
      // （タイ語のように文字が短い言語でチップが小さすぎてドラッグしにくいというフィードバックを受けて追加）
      const w=Math.max(48,20+textW(t.name));
      if(rowW>0&&rowW+GAP_X+w>innerW){rows++;rowW=w;}
      else{rowW+=(rowW>0?GAP_X:0)+w;}
    }
    return base+CHIP_MT+rows*CHIP_H+(rows-1)*ROW_GAP;
  };
  // FreeTimeCardの外枠(padding+border)の高さ。フォールバック用の概算値（outerRefでの実測が間に合わない
  // 最初のフレームのみ使う。px-3 pt-3 pb-3=24px相当+border 2px相当を17px基準フォントで見積もったもの）
  const FREE_CARD_CHROME_FALLBACK=27;

  type FreePassItem={slot:FreeSlot;freeY:number;finalH:number};
  const groupLayout:{g:TaskGroupData;top:number}[]=[];
  const freePassItems:FreePassItem[]=[];

  // Phase 0: pre-wake tasks — compact (card order, no time gap)
  // Only include tasks that are before wake AND before sleep (excludes post-midnight tasks when sleep is past midnight)
  let prevBottom=-16;
  for(const g of taskGroupList.filter(g=>{const rawM=toMin(g.startTime);return rawM<wakeMin&&sleepMin>wakeMin;})){
    const top=prevBottom+16;
    groupLayout.push({g,top});
    prevBottom=top+g.h;
  }

  // Wake card: right after pre-wake items (no clock-time gap)
  const wakeCardTop=prevBottom+16;
  prevBottom=wakeCardTop+WAKE_CARD_H;

  // Phase 1: daytime tasks + free slots, fully compacted in chronological
  // order — each card sits exactly CARD_GAP_MIN below the previous one,
  // regardless of the real clock-time gap between them. Wake/sleep join the
  // same compacted sequence. Each item's (realMinute, compactedTop) is
  // recorded as an anchor; current-time and drag interpolate between
  // anchors so they stay visually consistent with the compacted cards.
  const CARD_GAP_MIN=16;
  type DayItem=
    |{kind:'task';g:TaskGroupData;startMin:number;h:number}
    |{kind:'free';slot:FreeSlot;startMin:number;h:number};
  const dayItems:DayItem[]=[
    ...taskGroupList
      .filter(g=>{const m=adjM(g.startTime);return m>=wakeMin&&m<=sleepMinEff;})
      .map(g=>({kind:'task' as const,g,startMin:adjM(g.startTime),h:g.h})),
    ...freeSlots.map(s=>({kind:'free' as const,slot:s,startMin:adjM(s.start),
      h:measuredH[gkFree(s.start)]!=null
        ?measuredH[gkFree(s.start)]+(freeChromeRef.current[gkFree(s.start)]??FREE_CARD_CHROME_FALLBACK)
        :calcFreeContentH(laterPoolForEstimate)})),
  ].sort((a,b)=>a.startMin-b.startMin);

  // アンカーのyは各カードの「表示上の時刻ラベル位置」（アイコン/ラベル中央）に合わせる。
  // カード上端を使うと、カード高さが56pxを超える（メモ・締切ラベル等で伸びる）ほど
  // 実際の時刻ラベル（中央表示）とのズレが大きくなり、現在時刻バッジが該当タスクの
  // ラベルと視覚的に一致しない不具合があったため（ノード・ラベル描画と同じ計算式に統一）。
  type Anchor={min:number;y:number};
  const anchors:Anchor[]=[{min:wakeMin,y:wakeCardTop+WAKE_CARD_H/2}];

  let dayPrevBottom=wakeCardTop+WAKE_CARD_H;
  for(const item of dayItems){
    const top=dayPrevBottom+CARD_GAP_MIN;
    if(item.kind==='task') groupLayout.push({g:item.g,top});
    else freePassItems.push({slot:item.slot,freeY:top,finalH:item.h});
    const anchorY=item.kind==='task'?top+groupIconTop(item.g)+groupStackH(item.g)/2:top;
    anchors.push({min:item.startMin,y:anchorY});
    dayPrevBottom=top+item.h;
  }

  const freeLayout:{slot:FreeSlot;freeY:number;finalH:number}[]=freePassItems;

  // Sleep card: right after the last daytime card, fully compacted
  const sleepCardTop=dayPrevBottom+CARD_GAP_MIN;
  if(anchors[anchors.length-1].min!==sleepMinEff) anchors.push({min:sleepMinEff,y:sleepCardTop+SLEEP_CARD_H/2});

  // Phase 2: post-sleep tasks — compact (card order, no time gap)
  // Exclude Phase 0 tasks: only include tasks where rawMin >= wakeMin, or past-midnight sleep and rawMin >= sleepMin
  prevBottom=sleepCardTop+SLEEP_CARD_H;
  for(const g of taskGroupList.filter(g=>{const rawM=toMin(g.startTime);return adjM(g.startTime)>sleepMinEff&&(rawM>=wakeMin||(sleepMin<wakeMin&&rawM>=sleepMin));})){
    const top=prevBottom+16;
    groupLayout.push({g,top});
    prevBottom=top+g.h;
  }

  const hasHistoryCard=!!(todayHistory&&todayHistory.taskNames.length>0)&&date===todayStr();
  const HISTORY_CARD_H=44;

  const completedToday=tasks.filter(t=>t.completed&&t.date===date&&!t.isLater&&t.startTime);
  const showCompletedSection=date===todayStr()&&completedToday.length>0;
  const COMPLETED_SECTION_H=52+(completedToday.length>0?completedToday.length*36:40);
  const historyBottom=sleepCardTop+SLEEP_CARD_H+(hasHistoryCard?HISTORY_CARD_H+12:0);
  const completedSectionTop=historyBottom+16;
  const totalHeight=Math.max(prevBottom,historyBottom+(showCompletedSection?COMPLETED_SECTION_H+16:0))+32;

  // Piecewise time→Y: linear interpolation between the compacted anchors,
  // so current-time / drag stay visually aligned with the compacted cards.
  const layoutCalcY=(min:number):number=>{
    if(min<=anchors[0].min) return anchors[0].y;
    for(let i=0;i<anchors.length-1;i++){
      const a=anchors[i],b=anchors[i+1];
      if(min>=a.min&&min<=b.min){
        if(b.min===a.min) return a.y;
        return a.y+(min-a.min)/(b.min-a.min)*(b.y-a.y);
      }
    }
    return anchors[anchors.length-1].y;
  };

  // Layout zones: [time label area] [gap] [icon area centered on axis] [gap] [card area → right:0]
  const TIME_LABEL_W = 40;  // px — fits "HH:MM" at text-xs
  const AXIS_GAP     = 12;  // px — between label area and icon
  const ICON_HALF    = 28;  // px — half of 56px icon capsule
  const CARD_GAP     = 8;   // px — between icon right edge and card left

  const AXIS_X    = TIME_LABEL_W + AXIS_GAP + ICON_HALF;  // 72
  const CARD_LEFT = AXIS_X + ICON_HALF + CARD_GAP;         // 108

  // Y座標→時刻の逆引き（アンカー区分線形補間の逆関数）
  yToTimeRef.current=(clientY:number):string=>{
    const el=containerRef.current;
    const baseY=el?el.getBoundingClientRect().top:0;
    const timelineY=clientY-baseY;
    let min=anchors[0].min;
    if(timelineY>anchors[0].y){
      min=anchors[anchors.length-1].min;
      for(let i=0;i<anchors.length-1;i++){
        const a=anchors[i],b=anchors[i+1];
        if(timelineY>=a.y&&timelineY<=b.y){
          min=b.y===a.y?a.min:a.min+(timelineY-a.y)/(b.y-a.y)*(b.min-a.min);
          break;
        }
      }
    }
    const snapped=Math.round(min/5)*5;
    return fromMin(((snapped%1440)+1440)%1440);
  };

  // 時刻→スクリーンY（アンカー補間ベース、ドラッグオーバーレイ用）
  layoutYRef.current=(min:number):number=>{
    const el=containerRef.current;
    if(!el) return 0;
    return el.getBoundingClientRect().top+layoutCalcY(min);
  };

  return (
    <div ref={containerRef} className="relative" style={{height:`${totalHeight+32}px`,minHeight:'400px'}}>
      {/* vertical line — gradient between adjacent icon colors, dotted over free-time slots */}
      {(()=>{
        const nodes:{y:number;color:string}[]=[];
        nodes.push({y:wakeCardTop+WAKE_CARD_H/2,color:settings.wakeColor||'var(--c-primary)'});
        for(const {g,top} of groupLayout){
          const mid=g.tasks[Math.floor(g.tasks.length/2)];
          nodes.push({y:top+groupIconTop(g)+groupStackH(g)/2,color:mid?.color||'var(--c-primary)'});
        }
        nodes.push({y:sleepCardTop+SLEEP_CARD_H/2,color:settings.sleepColor||'var(--c-primary)'});
        nodes.sort((a,b)=>a.y-b.y);
        if(nodes.length===0) return null;

        const freeRanges=freeLayout.map(({slot,freeY,finalH})=>({
          // measuredHはFreeTimeCardの内側コンテンツ(padding抜き)の高さなので、
          // dayItemsの積み上げ計算(3349行目)と同じくchrome(padding/border)を足し戻す。
          // 足さないとカードの実際の高さより点線区間が短くなる不具合になる
          top:freeY, h:measuredH[gkFree(slot.start)]!=null
            ?measuredH[gkFree(slot.start)]+(freeChromeRef.current[gkFree(slot.start)]??FREE_CARD_CHROME_FALLBACK)
            :finalH
        }));

        const renderSeg=(key:string|number,top:number,h:number,c1:string,c2:string)=>{
          if(h<=0) return null;
          const overlaps=freeRanges
            .map(r=>({rt:Math.max(r.top,top)-top, rb:Math.min(r.top+r.h,top+h)-top}))
            .filter(o=>o.rb>o.rt);
          return (
            <div key={key} className="absolute overflow-hidden" style={{
              left:`${AXIS_X}px`,width:'4px',top:`${top}px`,height:`${h}px`,transform:'translateX(-0.5px)',
              background:c1===c2?c1:`linear-gradient(to bottom,${c1},${c2})`
            }}>
              {overlaps.map((o,oi)=>(
                <div key={oi} className="absolute" style={{
                  top:`${o.rt}px`,height:`${o.rb-o.rt}px`,left:0,right:0,
                  // 区切り部分の背景はFreeTimeCard自体の背景色(bg-gray-50)に合わせる。
                  // 白(#fff)固定にしていると、空き時間カードのgray-50背景の上で
                  // 区切り部分だけ僅かに白浮きして見え、点線がガサついて見える原因になっていた
                  backgroundImage:'repeating-linear-gradient(to bottom,transparent 0px,transparent 8px,#F9FAFB 8px,#F9FAFB 13px)'
                }}/>
              ))}
            </div>
          );
        };

        const elems=[];
        if(nodes[0].y>0) elems.push(renderSeg('pre',0,nodes[0].y,nodes[0].color,nodes[0].color));
        for(let i=0;i<nodes.length-1;i++)
          elems.push(renderSeg(i,nodes[i].y,nodes[i+1].y-nodes[i].y,nodes[i].color,nodes[i+1].color));
        const last=nodes[nodes.length-1];
        if(last.y<totalHeight) elems.push(renderSeg('post',last.y,totalHeight-last.y,last.color,last.color));
        return elems;
      })()}



      {/* wake/sleep axis labels */}
      <div className="absolute flex items-center" style={{top:`${wakeCardTop+WAKE_CARD_H/2}px`,transform:'translateY(-50%)',left:0}}>
        <span className="text-xs w-10 text-right pr-1 leading-none text-gray-300 lg:text-gray-500">{settings.wakeTime}</span>
      </div>
      <div className="absolute z-10 cursor-pointer active:opacity-70" style={{top:`${wakeCardTop}px`,left:`${AXIS_X-28}px`,width:'56px',height:'56px'}}
        onClick={()=>onPickColor?.('wake')}>
        <div className="w-full h-full flex items-center justify-center" style={{borderRadius:'28px',background:settings.wakeColor||'var(--c-primary)'}}>
          <AppIcons.wake size={24} className="text-white lg:scale-[0.85]"/>
        </div>
      </div>
      <div className="absolute flex items-center" style={{top:`${sleepCardTop+SLEEP_CARD_H/2}px`,transform:'translateY(-50%)',left:0}}>
        <span className="text-xs w-10 text-right pr-1 leading-none text-gray-300 lg:text-gray-500">{settings.sleepTime}</span>
      </div>
      <div className="absolute z-10 cursor-pointer active:opacity-70" style={{top:`${sleepCardTop}px`,left:`${AXIS_X-28}px`,width:'56px',height:'56px'}}
        onClick={()=>onPickColor?.('sleep')}>
        <div className="w-full h-full flex items-center justify-center" style={{borderRadius:'28px',background:settings.sleepColor||'var(--c-primary)'}}>
          <AppIcons.sleep size={24} className="text-white lg:scale-[0.85]"/>
        </div>
      </div>

      {/* left axis: event times only (wake, tasks, sleep) */}
      {(()=>{
        const items:{y:number;text:string}[]=[
          {y:wakeCardTop+WAKE_CARD_H/2,text:settings.wakeTime},
          ...groupLayout
            .filter(({g})=>{const sm=toMin(g.startTime);return sm!==wakeMin&&sm!==sleepMin;})
            .map(({g,top})=>({y:top+groupIconTop(g)+groupStackH(g)/2,text:g.startTime})),
          {y:sleepCardTop+SLEEP_CARD_H/2,text:settings.sleepTime},
        ];
        // proximity filter: skip labels within 16px of an earlier one
        const visible:{y:number;text:string}[]=[];
        for(const item of items){
          if(!visible.some(v=>Math.abs(v.y-item.y)<16)) visible.push(item);
        }
        return visible.map(({y,text})=>(
          <div key={`al-${text}`} className="absolute flex items-center" style={{top:`${y}px`,transform:'translateY(-50%)',left:0}}>
            <span className="text-xs w-10 text-right pr-1 leading-none text-gray-300 lg:text-gray-500 font-medium">{text}</span>
          </div>
        ));
      })()}

      {/* current time */}
      {date===todayStr()&&(nowMin>=wakeMin||sleepMinEff>1440&&nowMin<sleepMin)&&adjM(now)<=sleepMinEff&&(
        <div className="absolute flex items-center z-20 gap-1.5" style={{top:`${layoutCalcY(adjM(now))-12}px`,left:'-4px',right:0}}>
          <div className="bg-[var(--c-primary)] text-white font-bold px-2 py-1 rounded-full whitespace-nowrap" style={{fontSize:'12px'}}>{now}</div>
        </div>
      )}

      {/* wake card */}
      {(()=>{const patId=patternOverrides[date];const pat=patId?lifePatterns.find(p=>p.id===patId):null;return(
      <div className="absolute z-10 cursor-pointer active:opacity-70" style={{top:`${wakeCardTop}px`,left:`${CARD_LEFT}px`,right:'0px'}}
        onClick={()=>onEditTime?.('wake')}>
        <div className="flex items-center gap-2.5 bg-white rounded-2xl border border-gray-100 px-3 py-2.5 select-none" style={{boxShadow:'0 4px 12px rgba(0,0,0,0.06)'}}>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-gray-400 leading-none mb-0.5">{settings.wakeTime}</p>
            <p className="text-sm font-semibold text-gray-900">{tr('timelineWake')}</p>
          </div>
          {pat&&<span className="text-[11px] font-medium px-2 py-0.5 rounded-full" style={{background:pat.color+'22',color:pat.color}}>{pat.name}</span>}
        </div>
      </div>
      );})()}

      {/* sleep card */}
      {(()=>{const patId=patternOverrides[date];const pat=patId?lifePatterns.find(p=>p.id===patId):null;return(
      <div className="absolute z-10 cursor-pointer active:opacity-70" style={{top:`${sleepCardTop}px`,left:`${CARD_LEFT}px`,right:'0px'}}
        onClick={()=>onEditTime?.('sleep')}>
        <div className="flex items-center gap-2.5 bg-white rounded-2xl border border-gray-100 px-3 py-2.5 select-none" style={{boxShadow:'0 4px 12px rgba(0,0,0,0.06)'}}>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-gray-400 leading-none mb-0.5">{settings.sleepTime}</p>
            <p className="text-sm font-semibold text-gray-900">{tr('timelineSleep')}</p>
          </div>
          {pat&&<span className="text-[11px] font-medium px-2 py-0.5 rounded-full" style={{background:pat.color+'22',color:pat.color}}>{pat.name}</span>}
        </div>
      </div>
      );})()}

      {/* move history card */}
      {hasHistoryCard&&todayHistory&&(
        <>
          <div className="absolute z-10"
            style={{top:`${sleepCardTop+SLEEP_CARD_H+12}px`,left:`${CARD_LEFT}px`,right:'0px'}}
            onClick={()=>setHistoryOpen(true)}>
            <div className="flex items-center gap-2 bg-gray-50 rounded-xl border border-gray-100 px-3 py-2.5 active:bg-gray-100">
              <span className="text-xs text-gray-400">↩︎</span>
              <span className="text-xs text-gray-400 flex-1">{tr('timelineMovedTasksNotice').replace('{n}',String(todayHistory.taskNames.length))}</span>
              <AppIcons.caretRight size={12} className="text-gray-300"/>
            </div>
          </div>
          {historyOpen&&(
            <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-6"
              onClick={()=>setHistoryOpen(false)}>
              <div className="bg-white rounded-2xl p-4 w-full max-w-xs shadow-xl"
                onClick={e=>e.stopPropagation()}>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-sm font-semibold text-gray-900">{tr('timelineMovedTasksTitle')}</p>
                  <button onClick={()=>setHistoryOpen(false)}
                    className="w-6 h-6 bg-gray-100 rounded-full flex items-center justify-center text-gray-500 text-sm">×</button>
                </div>
                {todayHistory.taskNames.map((name,i)=>(
                  <div key={i} className="flex items-center gap-2.5 py-2 border-b border-gray-50 last:border-0">
                    <div className="w-4 h-4 rounded border border-gray-200 shrink-0"/>
                    <span className="text-sm text-gray-700">{name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* completed tasks section */}
      {showCompletedSection&&(
        <div className="absolute" style={{top:`${completedSectionTop}px`,left:`${CARD_LEFT}px`,right:'0px'}}>
          <div className="h-px bg-gray-200 mb-4"/>
          <div className="rounded-2xl bg-gray-50 border border-gray-100">
            <div className="flex items-center gap-2 px-4 pt-3 pb-2">
              <AppIcons.sparkle size={16} className="text-[var(--c-primary)] shrink-0"/>
              <span className="text-sm font-semibold text-gray-500">{tr('timelineCompletedTitle')}</span>
              {completedToday.length>0&&(
                <span className="ml-auto text-xs font-bold bg-[var(--c-primary)] text-white rounded-full px-2 py-0.5">{completedToday.length}</span>
              )}
            </div>
            <div className="px-3 pb-3">
              {completedToday.length===0?(
                <p className="text-xs text-gray-400 text-center py-2">{tr('timelineCompletedEmpty')}</p>
              ):(
                <div className="flex flex-col gap-1">
                  {completedToday.map(t=>(
                    <div key={t.id} className="flex items-center gap-2 bg-white rounded-xl px-3 py-2">
                      <div className="w-4 h-4 rounded bg-[var(--c-primary)] flex items-center justify-center shrink-0">
                        <svg width="9" height="7" viewBox="0 0 9 7" fill="none"><path d="M1 3.5L3.5 6L8 1" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                      </div>
                      <span className="text-xs text-gray-400 flex-1 line-through">{t.name}</span>
                      {t.startTime&&<span className="text-xs text-gray-300">{t.startTime}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* task groups */}
      {groupLayout.map(({g,top})=>{
        if(g.tasks.length===1){
          const task=g.tasks[0];
          const isDragging=dragTaskId===task.id;
          const isPressing=pressingId===task.id;
          const CapsuleIc=getTaskIcon(task.icon||defaultIconKey(task.name));
          return [
            <div key={`cap-${g.startTime}`} className="absolute z-10 cursor-pointer"
              style={{top:`${top}px`,left:`${AXIS_X-28}px`,width:'56px',height:`${Math.max(measuredH[task.id]??g.h,56)}px`}}
              onClick={e=>{e.stopPropagation();onEditIconSheet(task);}}>
              <div className="w-full h-full flex items-center justify-center active:opacity-70 transition-opacity" style={{borderRadius:'28px',background:task.color||'var(--c-primary)'}}>
                <CapsuleIc size={24} className={`lg:scale-[0.85] ${task.color?'text-white':'text-white'}`}/>
              </div>
            </div>,
            <div key={g.startTime} className={`absolute z-10 transition-transform select-none ${isPressing?'scale-95':''}`}
              ref={el=>{if(el){el.dataset.gk=task.id;roRef.current?.observe(el);}}}
              style={{top:`${top}px`,left:`${CARD_LEFT}px`,right:'0px',
                opacity:isDragging?0.25:1,pointerEvents:isDragging?'none':'auto'}}
              onTouchStart={e=>startLP(task,e)}
              onTouchEnd={cancelLP}
              onTouchMove={cancelLP}
              onMouseDown={e=>startMouseLP(task,e)}>
              <TaskCard task={task} onToggle={()=>onToggle(task.id)} onEdit={()=>handleEdit(task)} globalTags={globalTags} onSubtaskToggle={(sid)=>onSubtaskToggle(task.id,sid)} tabName={task.category?customTabs.find(t=>t.id===task.category)?.name:undefined} iconDelta={iconDelta} followUpSourceName={task.followUpSourceId?tasks.find(x=>x.id===task.followUpSourceId)?.name:undefined}/>
            </div>,
          ];
        }
        const CAPSULE_H=56,GAP=16,n=g.tasks.length;
        const stackTop=top+DUP_LABEL_H;
        const cardHeights=g.tasks.map(t=>Math.max(measuredH[t.id]??estimateTaskH(t),CAPSULE_H));
        const cardTops:number[]=[];
        { let acc=0; for(let i=0;i<n;i++){cardTops.push(acc);acc+=cardHeights[i]+GAP;} }
        const stackH=cardTops[n-1]+cardHeights[n-1];
        const centers=g.tasks.map((_,i)=>cardTops[i]+cardHeights[i]/2);
        // 境界はカード中心同士の中点ではなく、実際のカード間の隙間の中点にする（重要）。
        // 中心同士の中点だと2件のタスクが重複している場合、常にちょうど半々の分割に
        // 数学的に確定してしまい、カードの高さが大きく異なっていてもカプセルの分割位置が
        // それに追従しない不具合があった（例: 短いカードの隣に住所・メモ・タグ等で
        // 大幅に長くなったカードがあっても、アイコンカプセルは常に約50/50で分割される）。
        // 実際のカード間の隙間を境界にすることで、カプセルの伸縮がカードの実高さに追従する。
        const boundaries=cardTops.slice(1).map(t=>t-GAP/2);
        // 両端のカプセルは中心±CAPSULE_H/2ではなく、カード自体の実際の上端・下端まで伸ばす
        // （「タスクカードと同じ長さにしたい」という要望。固定56px幅だと、カードが56pxより
        // 大きい場合に上下が余ってカプセルだけ短く見える不具合があった）。
        const capTops=cardTops.map((ct,i)=>i===0?ct:boundaries[i-1]);
        const capBottoms=cardTops.map((ct,i)=>i===n-1?ct+cardHeights[i]:boundaries[i]);
        return [
          <div key={`dup-${g.startTime}`} className="absolute z-10 flex items-center gap-1"
            style={{top:`${top}px`,left:`${CARD_LEFT}px`,right:'0px',height:`${DUP_LABEL_H}px`}}>
            <span className="text-[var(--c-primary)]" style={{fontSize:'10px'}}>●</span>
            <span className="text-xs text-gray-400">{tr('timelineDuplicateNotice')}</span>
          </div>,
          <div key={`cap-${g.startTime}`} className="absolute z-10 pointer-events-none"
            style={{top:`${stackTop}px`,left:`${AXIS_X-28}px`,width:'56px',height:`${stackH}px`,overflow:'visible'}}>
            {g.tasks.map((task,i)=>(
              <div key={`bg-${task.id}`} className="absolute" style={{
                top:`${capTops[i]}px`,left:0,width:'56px',height:`${capBottoms[i]-capTops[i]}px`,
                background:task.color||'var(--c-primary)',
                borderTopLeftRadius:i===0?28:0,borderTopRightRadius:i===0?28:0,
                borderBottomLeftRadius:i===n-1?28:0,borderBottomRightRadius:i===n-1?28:0,
              }}/>
            ))}
            {boundaries.map((b,i)=>(
              <div key={`div-${i}`} className="absolute" style={{top:`${b-1}px`,left:0,width:'56px',height:'2px',background:'white'}}/>
            ))}
            {g.tasks.map((task,i)=>{
              const Ic=getTaskIcon(task.icon||defaultIconKey(task.name||''));
              return(
                <div key={`ic-${task.id}`} className="absolute flex items-center justify-center" style={{top:`${centers[i]-12}px`,left:0,width:'56px',height:'24px'}}>
                  <Ic size={24} className="text-white lg:scale-[0.85]"/>
                </div>
              );
            })}
          </div>,
          <div key={g.startTime} className="absolute z-10"
            ref={el=>{
              // 単一タスクグループ⇔重複グループの切り替えで同じReact key(g.startTime)の
              // DOMノードが再利用されるため、以前このノードが単一タスクグループとして
              // data-gk=task.idで観測されていた場合、そのまま残り続けてしまう
              // （refコールバックはnullで呼ばれてもクリーンアップできないReactの制約のため）。
              // 放置すると、このラッパー全体（複数カードぶんの高さ）が子カードと同じ
              // task.idキーで誤って測定され、measuredHが汚染されてカードの重なり・隙間の
              // 原因になる。古いdata-gkが残っていたら明示的に解除する。
              if(el&&el.dataset.gk){roRef.current?.unobserve(el);delete el.dataset.gk;}
            }}
            style={{top:`${stackTop}px`,left:`${CARD_LEFT}px`,right:'0px'}}>
            <div style={{display:'flex',flexDirection:'column',gap:`${GAP}px`}}>
              {g.tasks.map(task=>{
                const isDragging=dragTaskId===task.id;
                const isPressing=pressingId===task.id;
                return (
                  <div key={task.id}
                    className={`select-none transition-transform${isPressing?' scale-95':''}`}
                    style={{opacity:isDragging?0.25:1,pointerEvents:isDragging?'none':'auto'}}
                    ref={el=>{if(el){el.dataset.gk=task.id;roRef.current?.observe(el);}}}
                    onTouchStart={e=>startLP(task,e)}
                    onTouchEnd={cancelLP}
                    onTouchMove={cancelLP}
                    onMouseDown={e=>startMouseLP(task,e)}>
                    <TaskCard task={task} onToggle={()=>onToggle(task.id)} onEdit={()=>handleEdit(task)} globalTags={globalTags} onSubtaskToggle={(sid)=>onSubtaskToggle(task.id,sid)} tabName={task.category?customTabs.find(t=>t.id===task.category)?.name:undefined} iconDelta={iconDelta} followUpSourceName={task.followUpSourceId?tasks.find(x=>x.id===task.followUpSourceId)?.name:undefined}/>
                  </div>
                );
              })}
            </div>
          </div>,
        ];
      })}

      {/* free time cards */}
      {freeLayout.map(({slot,freeY,finalH},i)=>{
        const fits=laterPoolVisible;
        return (
          <div key={i} className="absolute z-10" style={{top:`${freeY}px`,left:`${CARD_LEFT}px`,right:'0px'}}>
            <FreeTimeCard slot={slot} fits={fits} moreCount={laterPoolMoreCount} height={finalH} onDragStart={onDragStart} onMoreClick={onOpenLater} iconDelta={iconDelta}
              measureRef={el=>{if(el){el.dataset.gk=gkFree(slot.start);roRef.current?.observe(el);}}}
              outerRef={el=>{
                if(!el) return;
                const key=gkFree(slot.start);
                const cs=getComputedStyle(el);
                freeChromeRef.current[key]=parseFloat(cs.paddingTop)+parseFloat(cs.paddingBottom)+parseFloat(cs.borderTopWidth)+parseFloat(cs.borderBottomWidth);
              }}/>
          </div>
        );
      })}

      {/* empty state */}
      {dayTasks.length===0&&freeSlots.length===0&&(
        <div className="absolute inset-0 flex flex-col items-center justify-center" style={{left:`${CARD_LEFT}px`}}>
          <AppIcons.task size={40} className="mb-2 text-gray-300"/>
          <p className="text-sm text-gray-400">{tr('timelineEmptyTitle')}</p>
          <p className="text-xs text-gray-300 mt-1">{tr('timelineEmptySubtitle')}</p>
        </div>
      )}
    </div>
  );
}

// ── ShopNotifPanel ────────────────────────────────────────────────────────────

function ShopNotifPanel({settings,onChange,notificationsEnabled=true,onEnableNotifications}:{
  settings:ShopNotifSetting[];
  onChange:(s:ShopNotifSetting[])=>void;
  notificationsEnabled?:boolean;
  onEnableNotifications?:()=>void;
}) {
  const {tr,language} = useI18n();
  const DOW=language==='ja'?['日','月','火','水','木','金','土']:language==='ko'?DAY_NAMES_KO:language==='zh-TW'?DAY_NAMES_ZH_TW:language==='es'?DAY_NAMES_ES:language==='pt'?DAY_NAMES_PT:language==='vi'?DAY_NAMES_VI:language==='th'?DAY_NAMES_TH:language==='id'?DAY_NAMES_ID:DAY_NAMES_EN;
  const [editing,setEditing]=useState<ShopNotifSetting|null>(null);
  const [adding,setAdding]=useState(false);
  const fmtDays=(days:number[])=>{
    if(days.length===7) return tr('everyDayLabel');
    if(days.length===2&&days.includes(0)&&days.includes(6)) return tr('weekendLabel');
    if(days.length===5&&!days.includes(0)&&!days.includes(6)) return tr('weekdayLabel');
    return [...days].sort((a,b)=>a-b).map(d=>DOW[d]).join(language==='ja'?'・':', ');
  };
  const startAdd=()=>{
    setEditing({id:Math.random().toString(36).slice(2),days:[1,2,3,4,5],time:'09:00',enabled:true});
    setAdding(true);
  };
  const startEdit=(s:ShopNotifSetting)=>{ setEditing(s); setAdding(false); };
  const save=(s:ShopNotifSetting)=>{
    if(adding) onChange([...settings,s]);
    else onChange(settings.map(x=>x.id===s.id?s:x));
    setEditing(null);setAdding(false);
  };
  const del=(id:string)=>onChange(settings.filter(s=>s.id!==id));
  const [deleteId,setDeleteId]=useState<string|null>(null);
  const toggleEnabled=(id:string)=>{
    const target=settings.find(s=>s.id===id);
    if(target&&!target.enabled&&!notificationsEnabled){
      const ok=window.confirm(tr('notifOffConfirm'));
      if(!ok) return;
      onEnableNotifications?.();
    }
    onChange(settings.map(s=>s.id===id?{...s,enabled:!s.enabled}:s));
  };
  return (
    <div className="px-4 pb-6">
      <div className="flex items-center justify-between mb-3 mt-1">
        <p className="text-sm font-semibold text-gray-700">{tr('shopNotifTitle')}</p>
        <button onClick={startAdd} disabled={!!editing}
          className="flex items-center gap-1 px-3 py-1.5 bg-[var(--c-primary)] text-white rounded-xl text-sm font-semibold disabled:opacity-40">
          <AppIcons.plus size={14}/>{tr('addButton')}
        </button>
      </div>
      {settings.length===0&&!editing&&(
        <p className="text-sm text-gray-400 text-center py-4">{tr('noShopNotifYet')}</p>
      )}
      <div className="space-y-2">
        {settings.map(s=>(
          <div key={s.id} className="bg-white rounded-2xl shadow-sm px-4 py-3 flex items-center gap-3">
            <AppIcons.bell size={16} className={s.enabled?'text-[var(--c-primary)]':'text-gray-300'}/>
            <button onClick={()=>startEdit(s)} className="flex-1 min-w-0 text-left">
              <p className="text-sm font-medium text-gray-800">{fmtDays(s.days)}</p>
              <p className="text-xs text-gray-400">{s.time}</p>
            </button>
            <button onClick={()=>toggleEnabled(s.id)}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${s.enabled?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${s.enabled?'left-[18px]':'left-0.5'}`}/>
            </button>
            <button onClick={()=>setDeleteId(s.id)} className="text-gray-300 active:text-[#D97A7A] shrink-0">
              <AppIcons.trash size={16}/>
            </button>
          </div>
        ))}
      </div>
      {deleteId&&(
        <div className="fixed inset-0 z-[110] bg-black/40 flex items-center justify-center p-4" onClick={()=>setDeleteId(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md mx-auto p-5" onClick={e=>e.stopPropagation()}>
            <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteNotifConfirmTitle')}</p>
            <p className="text-center text-[13px] text-gray-400 mb-6">{tr('cantUndoBody')}</p>
            <div className="flex gap-2">
              <button onClick={()=>setDeleteId(null)}
                className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
              <button onClick={()=>{del(deleteId);setDeleteId(null);}}
                className="flex-1 py-3 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
            </div>
          </div>
        </div>
      )}
      {editing&&(
        <div className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4" onClick={()=>{setEditing(null);setAdding(false);}}>
          <div className="bg-white w-full max-w-md mx-auto rounded-3xl max-h-[85vh] overflow-y-auto p-4" onClick={e=>e.stopPropagation()}>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">{tr('dowSectionLabel')}</p>
            <div className="flex gap-2 flex-wrap mb-4">
              {DOW.map((d,i)=>(
                <button key={i} onClick={()=>{
                  const days=editing.days.includes(i)?editing.days.filter(x=>x!==i):[...editing.days,i];
                  setEditing({...editing,days});
                }}
                  className={`w-9 h-9 rounded-full text-sm font-semibold transition-colors ${editing.days.includes(i)?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                  {d}
                </button>
              ))}
            </div>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('timeSectionLabel')}</p>
            <input type="time" value={editing.time} onChange={e=>setEditing({...editing,time:e.target.value})}
              className="border border-gray-200 rounded-xl px-2 py-2 text-sm bg-gray-50 w-full block mb-4" style={{boxSizing:'border-box'}}/>
            <div className="flex gap-2">
              <button onClick={()=>{setEditing(null);setAdding(false);}}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
                {tr('cancelButton')}
              </button>
              <button onClick={()=>save(editing)} disabled={editing.days.length===0}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white active:opacity-80 disabled:opacity-40">
                {tr('taskModalSave')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── ShopLocationPanel ─────────────────────────────────────────────────────────

// 標準OpenStreetMapタイル（無料・APIキー不要）を使った軽量な地図ピッカー（ライブラリ追加なし）。
// CARTO Voyagerタイルへ一時切り替えていたが、CARTOの無料匿名アクセスがAPIキー必須に変わり
// （basemaps.cartocdn.comが403 "API KEY REQUIRED"を返すようになった）、地図が表示されなくなる
// 不具合が発生したためtile.openstreetmap.orgに戻した。APIキー不要な配信元へ再度切り替える時は
// 実際にcurlでタイルが200で返ることを確認してから変更すること。
// ピンは画面中央に固定し、地図側をドラッグして動かす（Google/Appleマップと同じUX）。
function ShopMapPicker({initialCenter,onConfirm,onCancel}:{
  initialCenter:{lat:number;lng:number};
  onConfirm:(loc:{name:string;lat:number;lng:number})=>void;
  onCancel:()=>void;
}) {
  const {tr} = useI18n();
  const TILE=256, W=304, H=240;
  const [center,setCenter]=useState(initialCenter);
  const [zoom,setZoom]=useState(17);
  const [drag,setDrag]=useState({x:0,y:0});
  const dragStart=useRef<{x:number;y:number}|null>(null);
  const [pinchScale,setPinchScale]=useState(1);
  const pinchStart=useRef<{dist:number;zoom:number}|null>(null);
  const [confirming,setConfirming]=useState(false);
  const [myLocation,setMyLocation]=useState<{lat:number;lng:number}|null>(null);
  const [locating,setLocating]=useState(false);
  const [mapQuery,setMapQuery]=useState('');
  const [mapResults,setMapResults]=useState<{name:string;lat:number;lng:number}[]>([]);
  const [mapSearching,setMapSearching]=useState(false);

  const lonLatToPx=(lon:number,lat:number,z:number)=>{
    const n=2**z;
    const x=(lon+180)/360*n*TILE;
    const latRad=lat*Math.PI/180;
    const y=(1-Math.log(Math.tan(latRad)+1/Math.cos(latRad))/Math.PI)/2*n*TILE;
    return {x,y};
  };
  const pxToLonLat=(x:number,y:number,z:number)=>{
    const n=2**z;
    const lon=x/(n*TILE)*360-180;
    const latRad=Math.atan(Math.sinh(Math.PI*(1-2*y/(n*TILE))));
    return {lon,lat:latRad*180/Math.PI};
  };

  const centerPx=lonLatToPx(center.lng,center.lat,zoom);
  const centerTileX=Math.floor(centerPx.x/TILE), centerTileY=Math.floor(centerPx.y/TILE);
  const fracX=centerPx.x-centerTileX*TILE, fracY=centerPx.y-centerTileY*TILE;
  const wrapLeft=W/2-(TILE+fracX), wrapTop=H/2-(TILE+fracY);
  const n=2**zoom;
  const tiles:{left:number;top:number;tx:number;ty:number}[]=[];
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    const ty=centerTileY+dy;
    if(ty<0||ty>=n) continue;
    tiles.push({left:(dx+1)*TILE,top:(dy+1)*TILE,tx:((centerTileX+dx)%n+n)%n,ty});
  }

  const onStart=(x:number,y:number)=>{ dragStart.current={x,y}; };
  const onMove=(x:number,y:number)=>{
    if(!dragStart.current) return;
    setDrag({x:x-dragStart.current.x,y:y-dragStart.current.y});
  };
  const onEnd=()=>{
    if(!dragStart.current) return;
    const {lon,lat}=pxToLonLat(centerPx.x-drag.x,centerPx.y-drag.y,zoom);
    setCenter({lat,lng:lon});
    setDrag({x:0,y:0});
    dragStart.current=null;
  };

  const touchDist=(a:React.Touch,b:React.Touch)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
  const onTouchStart=(e:React.TouchEvent)=>{
    e.stopPropagation();
    if(e.touches.length===2){
      dragStart.current=null;
      pinchStart.current={dist:touchDist(e.touches[0],e.touches[1]),zoom};
    } else if(e.touches.length===1){
      onStart(e.touches[0].clientX,e.touches[0].clientY);
    }
  };
  const onTouchMove=(e:React.TouchEvent)=>{
    e.stopPropagation();
    if(e.touches.length===2&&pinchStart.current){
      setPinchScale(touchDist(e.touches[0],e.touches[1])/pinchStart.current.dist);
    } else if(e.touches.length===1){
      onMove(e.touches[0].clientX,e.touches[0].clientY);
    }
  };
  const onTouchEnd=(e:React.TouchEvent)=>{
    e.stopPropagation();
    if(pinchStart.current){
      const newZoom=Math.min(19,Math.max(12,Math.round(pinchStart.current.zoom+Math.log2(pinchScale))));
      setZoom(newZoom);
      setPinchScale(1);
      pinchStart.current=null;
    }
    if(e.touches.length===0) onEnd();
  };

  const confirm=async()=>{
    setConfirming(true);
    let name=tr('mapPickedPlaceFallback');
    try{
      // fetch自体にタイムアウトが無いと、APIの応答が返ってこない場合に
      // ボタンが「取得中...」のまま永久に固まる不具合があった（getCurrentCoords
      // と同じく、必ずどこかでフォールバックに抜けるようにする）
      const res=await Promise.race([
        fetch(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lon=${center.lng}&lat=${center.lat}`),
        new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('timeout')),6000)),
      ]);
      const data=await res.json() as {results?:{lv01Nm?:string;muniCd?:string}};
      if(data.results?.lv01Nm) name=data.results.lv01Nm;
    }catch{
      // 逆ジオコーディングに失敗・タイムアウトしても座標だけで登録を続行
    }
    onConfirm({name,lat:center.lat,lng:center.lng});
    setConfirming(false);
  };

  const doMapSearch=async()=>{
    const q=mapQuery.trim();
    if(!q) return;
    setMapSearching(true);
    try{
      const res=await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&countrycodes=jp&limit=6&accept-language=ja`);
      const data=await res.json() as {display_name:string;lat:string;lon:string}[];
      setMapResults(data.map(d=>({name:d.display_name,lat:parseFloat(d.lat),lng:parseFloat(d.lon)})));
    }catch{
      setMapResults([]);
    }
    setMapSearching(false);
  };
  const pickMapResult=(r:{name:string;lat:number;lng:number})=>{
    setCenter({lat:r.lat,lng:r.lng});
    setMapResults([]);
    setMapQuery('');
  };

  const useMyLocation=()=>{
    setLocating(true);
    getCurrentCoords(10000).then(loc=>{
      setLocating(false);
      if(!loc){ alert(tr('couldNotGetLocation')); return; }
      setMyLocation(loc);
      setCenter(loc);
    });
  };

  // 地図を開いた瞬間に画面をブロックせず表示し、裏で現在地取得を試みて
  // 取れたらピンを自動的に現在地へ寄せる（ユーザーがまだ地図を操作していない場合のみ）。
  // 失敗してもアラートは出さず、既定の中心のまま静かにフォールバックする。
  useEffect(()=>{
    let cancelled=false;
    getCurrentCoords(7000).then(loc=>{
      if(cancelled||!loc) return;
      setMyLocation(loc);
      if(!dragStart.current) setCenter(loc);
    });
    return ()=>{ cancelled=true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  const myDotPx = myLocation ? lonLatToPx(myLocation.lng,myLocation.lat,zoom) : null;
  const myDotLeft = myDotPx ? W/2+(myDotPx.x-centerPx.x)+drag.x : null;
  const myDotTop  = myDotPx ? H/2+(myDotPx.y-centerPx.y)+drag.y : null;

  return (
    <div>
      <div className="flex gap-2 mb-2">
        <input value={mapQuery} onChange={e=>setMapQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();doMapSearch();}}}
          placeholder={tr('addressPlaceholder')}
          className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
        <button onClick={doMapSearch} disabled={mapSearching||!mapQuery.trim()}
          className="px-4 py-2 bg-gray-100 rounded-xl text-sm font-semibold text-gray-700 shrink-0 disabled:opacity-40">
          {mapSearching?tr('searchingLabel'):tr('searchLabel')}
        </button>
      </div>
      {mapResults.length>0&&(
        <div className="space-y-1 mb-2 max-h-32 overflow-y-auto">
          {mapResults.map((r,i)=>(
            <button key={i} onClick={()=>pickMapResult(r)}
              className="w-full text-left px-3 py-2 rounded-xl bg-gray-50 active:bg-gray-100 text-sm text-gray-700 truncate">
              {r.name}
            </button>
          ))}
        </div>
      )}
      <div className="relative rounded-xl overflow-hidden bg-gray-100 mb-3 select-none touch-none"
        style={{width:'100%',height:H}}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onMouseDown={e=>onStart(e.clientX,e.clientY)}
        onMouseMove={e=>{if(dragStart.current)onMove(e.clientX,e.clientY);}}
        onMouseUp={onEnd}
        onMouseLeave={()=>{if(dragStart.current)onEnd();}}
      >
        <div className="absolute" style={{inset:0,transform:`scale(${pinchScale})`,transformOrigin:'center center'}}>
          <div className="absolute" style={{left:wrapLeft+drag.x,top:wrapTop+drag.y,width:TILE*3,height:TILE*3}}>
            {tiles.map((t,i)=>(
              <img key={i} src={`https://tile.openstreetmap.org/${zoom}/${t.tx}/${t.ty}.png`} draggable={false} alt=""
                style={{position:'absolute',left:t.left,top:t.top,width:TILE,height:TILE}}/>
            ))}
          </div>
        </div>
        {myDotLeft!==null&&myDotTop!==null&&(
          <div className="absolute pointer-events-none" style={{left:myDotLeft,top:myDotTop,transform:'translate(-50%,-50%)'}}>
            <div className="w-3.5 h-3.5 rounded-full bg-blue-500 border-2 border-white" style={{boxShadow:'0 0 0 4px rgba(59,130,246,0.25)'}}/>
          </div>
        )}
        <div className="absolute pointer-events-none" style={{left:'50%',top:'50%',transform:'translate(-50%,-100%)'}}>
          <AppIcons.location size={32} className="text-[var(--c-primary)]"/>
        </div>
        <div className="absolute bottom-1 right-1.5 bg-white/80 rounded px-1 text-[9px] text-gray-500">© OpenStreetMap</div>
        <div className="absolute top-2 right-2 flex flex-col gap-1.5">
          <button onClick={()=>setZoom(z=>Math.min(19,z+1))} className="w-7 h-7 bg-white rounded-lg shadow text-gray-600 font-bold">+</button>
          <button onClick={()=>setZoom(z=>Math.max(12,z-1))} className="w-7 h-7 bg-white rounded-lg shadow text-gray-600 font-bold">−</button>
        </div>
        <button onClick={useMyLocation} disabled={locating}
          className="absolute bottom-2 left-2 w-8 h-8 bg-white rounded-lg shadow flex items-center justify-center text-gray-600 disabled:opacity-50">
          <AppIcons.crosshair size={16}/>
        </button>
      </div>
      <p className="text-xs text-gray-400 text-center mb-3">{tr('mapDragPinchHint')}</p>
      <div className="flex gap-2">
        <button onClick={onCancel} className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
          {tr('backButton')}
        </button>
        <button onClick={confirm} disabled={confirming}
          className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white active:opacity-80 disabled:opacity-50">
          {confirming?tr('mapConfirmingLabel'):tr('confirmThisLocationButton')}
        </button>
      </div>
    </div>
  );
}

function ShopLocationPanel({locations,onChange,isPremium,onProPrompt,onRequestLocationPermission}:{
  locations:ShopLocation[];
  onChange:(l:ShopLocation[])=>void;
  isPremium:boolean;
  onProPrompt:(feature:string)=>void;
  onRequestLocationPermission?:(source:string)=>Promise<boolean>;
}) {
  const {tr} = useI18n();
  const [adding,setAdding]=useState(false);
  const [mapMode,setMapMode]=useState(false);
  const [mapCenter,setMapCenter]=useState<{lat:number;lng:number}|null>(null);
  const [searchQuery,setSearchQuery]=useState('');
  const [searchResults,setSearchResults]=useState<{name:string;lat:number;lng:number}[]>([]);
  const [searching,setSearching]=useState(false);
  const [pendingCoord,setPendingCoord]=useState<{name:string;lat:number;lng:number}|null>(null);
  const [radius,setRadius]=useState<100|300|500>(300);
  const [locating,setLocating]=useState(false);
  const [permStatus,setPermStatus]=useState<{location:string;notifications:string}|null>(null);
  const confirmAddingRef=useRef(false);

  useEffect(()=>{ checkGeofencePermissions().then(setPermStatus); },[]);

  const doSearch=async()=>{
    const q=searchQuery.trim();
    if(!q) return;
    setSearching(true);
    try{
      const res=await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&countrycodes=jp&limit=8&accept-language=ja`);
      const data=await res.json() as {display_name:string;lat:string;lon:string}[];
      setSearchResults(data.map(d=>({name:d.display_name,lat:parseFloat(d.lat),lng:parseFloat(d.lon)})));
    }catch{
      setSearchResults([]);
    }
    setSearching(false);
  };

  const useCurrentLocation=()=>{
    setLocating(true);
    getCurrentCoords(10000).then(loc=>{
      setLocating(false);
      if(!loc){ alert(tr('couldNotGetLocation')); return; }
      setMapCenter(loc);
      setMapMode(true);
    });
  };

  // 地図はすぐに表示し、現在地への自動センタリングは ShopMapPicker 内部で
  // 裏側で試みる（ここで待ってから開くと表示までのラグが大きくなるため）
  const openMapMode=()=>{
    setMapCenter(null);
    setMapMode(true);
  };

  const [editLocId,setEditLocId]=useState<string|null>(null);

  const cancelAdd=()=>{ confirmAddingRef.current=false;setAdding(false);setMapMode(false);setMapCenter(null);setPendingCoord(null);setSearchQuery('');setSearchResults([]);setRadius(300);setEditLocId(null); };

  const startEditLocation=(l:ShopLocation)=>{
    setEditLocId(l.id);
    setPendingCoord({name:l.name,lat:l.lat,lng:l.lng});
    setRadius(l.radius);
    setAdding(true);
  };

  const confirmAdd=async()=>{
    if(!pendingCoord) return;
    if(!isPremium){ onProPrompt(tr('proFeatureLocationNotify')); return; }
    if(confirmAddingRef.current) return;
    confirmAddingRef.current=true;
    const ok=await (onRequestLocationPermission?onRequestLocationPermission('shop_location'):ensureGeofencePermission('shop_location'));
    const status=await checkGeofencePermissions();
    setPermStatus(status);
    if(!ok){ confirmAddingRef.current=false; return; }
    if(editLocId){
      onChange(locations.map(l=>l.id===editLocId?{...l,name:pendingCoord.name,lat:pendingCoord.lat,lng:pendingCoord.lng,radius}:l));
    }else{
      onChange([...locations,{id:uid(),name:pendingCoord.name,lat:pendingCoord.lat,lng:pendingCoord.lng,radius,enabled:true}]);
      logAnalyticsEvent('location_notification_created',{radius});
    }
    cancelAdd();
  };

  const toggle=(id:string)=>{
    const target=locations.find(l=>l.id===id);
    if(target&&!target.enabled&&!isPremium){ onProPrompt(tr('proFeatureLocationNotify')); return; }
    onChange(locations.map(l=>l.id===id?{...l,enabled:!l.enabled}:l));
  };
  const del=(id:string)=>onChange(locations.filter(l=>l.id!==id));
  const [deleteId,setDeleteId]=useState<string|null>(null);

  // location==='limited'は「Appの使用中のみ許可」状態。バックグラウンドのジオフェンス監視には
  // 「常に許可」が必須なため、明確な拒否(denied)と同様にバナーで案内する
  const permDenied = permStatus!==null && (permStatus.location==='denied'||permStatus.location==='limited'||permStatus.notifications==='denied');

  return (
    <div className="px-4 pb-6">
      <div className="flex items-center justify-between mb-3 mt-1">
        <p className="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
          {tr('fieldLocationNotify')}
          {!isPremium&&<span className="inline-flex items-center gap-0.5 border border-gray-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-gray-400 leading-none tracking-wide">★ PRO</span>}
        </p>
        <button onClick={()=>setAdding(true)} disabled={adding}
          className="flex items-center gap-1 px-3 py-1.5 bg-[var(--c-primary)] text-white rounded-xl text-sm font-semibold disabled:opacity-40">
          <AppIcons.plus size={14}/>{tr('addButton')}
        </button>
      </div>
      {permDenied&&(
        <div className="bg-amber-50 rounded-2xl px-4 py-3 mb-3 flex items-start gap-2">
          <AppIcons.location size={16} className="text-amber-500 shrink-0 mt-0.5"/>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-amber-700 leading-relaxed mb-2">{tr('permissionBannerText')}</p>
            <button onClick={()=>openAppSettings()}
              className="px-3 py-1.5 bg-amber-100 text-amber-800 rounded-lg text-xs font-semibold active:bg-amber-200">
              {tr('openSettingsAppButton')}
            </button>
          </div>
        </div>
      )}
      {locations.length===0&&!adding&&(
        <p className="text-sm text-gray-400 text-center py-4">{tr('noLocationsYet')}</p>
      )}
      <div className="space-y-2">
        {locations.map(l=>(
          <div key={l.id} className="bg-white rounded-2xl shadow-sm px-4 py-3 flex items-center gap-3">
            <AppIcons.location size={16} className={l.enabled?'text-[var(--c-primary)]':'text-gray-300'}/>
            <button onClick={()=>startEditLocation(l)} className="flex-1 min-w-0 text-left">
              <p className="text-sm font-medium text-gray-800 truncate">{l.name}</p>
              <p className="text-xs text-gray-400">{tr('radiusLabel').replace('{r}',String(l.radius))}</p>
            </button>
            <button onClick={()=>toggle(l.id)}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${l.enabled?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${l.enabled?'left-[18px]':'left-0.5'}`}/>
            </button>
            <button onClick={()=>setDeleteId(l.id)} className="text-gray-300 active:text-[#D97A7A] shrink-0">
              <AppIcons.trash size={16}/>
            </button>
          </div>
        ))}
      </div>
      {deleteId&&(
        <div className="fixed inset-0 z-[110] bg-black/40 flex items-center justify-center p-4" onClick={()=>setDeleteId(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md mx-auto p-5" onClick={e=>e.stopPropagation()}>
            <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteLocationConfirmTitle')}</p>
            <p className="text-center text-[13px] text-gray-400 mb-6">{tr('cantUndoBody')}</p>
            <div className="flex gap-2">
              <button onClick={()=>setDeleteId(null)}
                className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
              <button onClick={()=>{del(deleteId);setDeleteId(null);}}
                className="flex-1 py-3 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
            </div>
          </div>
        </div>
      )}
      {adding&&(
        <div className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4" onClick={cancelAdd}>
          <div className="bg-white w-full max-w-md mx-auto rounded-3xl max-h-[85vh] overflow-y-auto p-4" onClick={e=>e.stopPropagation()}>
            {!pendingCoord?(
              <>
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('searchLocationSectionLabel')}</p>
                <div className="flex gap-2 mb-3">
                  <input value={searchQuery} onChange={e=>setSearchQuery(e.target.value)}
                    onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();doSearch();}}}
                    placeholder={tr('addressPlaceholder')}
                    className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
                  <button onClick={doSearch} disabled={searching||!searchQuery.trim()}
                    className="px-4 py-2 bg-gray-100 rounded-xl text-sm font-semibold text-gray-700 shrink-0 disabled:opacity-40">
                    {searching?tr('searchingLabel'):tr('searchLabel')}
                  </button>
                </div>
                {searchResults.length>0&&(
                  <div className="space-y-1 mb-3 max-h-40 overflow-y-auto">
                    {searchResults.map((r,i)=>(
                      <button key={i} onClick={()=>setPendingCoord(r)}
                        className="w-full text-left px-3 py-2 rounded-xl bg-gray-50 active:bg-gray-100 text-sm text-gray-700 truncate">
                        {r.name}
                      </button>
                    ))}
                  </div>
                )}
                <button onClick={openMapMode} disabled={locating}
                  className="w-full py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200 mb-2 disabled:opacity-40">
                  {locating?tr('gettingLocationLabel'):tr('pickOnMapButton')}
                </button>
                <button onClick={useCurrentLocation} disabled={locating}
                  className="w-full py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200 mb-3 disabled:opacity-40">
                  {locating?tr('gettingLocationLabel'):tr('useCurrentLocationButton')}
                </button>
                <button onClick={cancelAdd} className="w-full py-2.5 rounded-xl text-sm font-semibold bg-gray-50 text-gray-400">
                  {tr('cancelButton')}
                </button>
              </>
            ):(
              <>
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('notifyRadiusSectionLabel')}</p>
                <div className="flex gap-2 mb-4">
                  {([100,300,500] as const).map(r=>(
                    <button key={r} onClick={()=>setRadius(r)}
                      className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${radius===r?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                      {r}m
                    </button>
                  ))}
                </div>
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('nameSectionLabel')}</p>
                <input value={pendingCoord.name} onChange={e=>setPendingCoord({...pendingCoord,name:e.target.value})}
                  placeholder={tr('placeNamePlaceholder')}
                  className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 mb-4"/>
                <button onClick={()=>{setMapCenter({lat:pendingCoord.lat,lng:pendingCoord.lng});setMapMode(true);}}
                  className="w-full py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200 mb-4">
                  {tr('changeOnMapButton')}
                </button>
                <div className="flex gap-2">
                  <button onClick={()=>{editLocId?cancelAdd():setPendingCoord(null);}}
                    className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
                    {editLocId?tr('cancelButton'):tr('backButton')}
                  </button>
                  <button onClick={confirmAdd}
                    className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white active:opacity-80">
                    {editLocId?tr('taskModalSave'):tr('registerButton')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {adding&&mapMode&&(
        <div className="fixed inset-0 z-[110] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>{setMapMode(false);setMapCenter(null);}}>
          <div className="bg-white w-full max-w-md mx-auto rounded-t-3xl lg:rounded-b-3xl p-4" onClick={e=>e.stopPropagation()}>
            <ShopMapPicker
              initialCenter={mapCenter??searchResults[0]??{lat:35.681236,lng:139.767125}}
              onConfirm={loc=>{setPendingCoord(prev=>editLocId&&prev?{...loc,name:prev.name}:loc);setMapMode(false);setMapCenter(null);}}
              onCancel={()=>{setMapMode(false);setMapCenter(null);}}/>
          </div>
        </div>
      )}
    </div>
  );
}

// ── ForgetAlertsPanel（忘れ物防止アラート・PRO機能）────────────────────────────────

type ForgetAlertDraft = Omit<ForgetAlert,'location'> & { location: {name:string;lat:number;lng:number}|null };

function ForgetAlertsPanel({alerts,onChange,isPremium,onProPrompt,onRequestLocationPermission}:{
  alerts:ForgetAlert[];
  onChange:(a:ForgetAlert[])=>void;
  isPremium:boolean;
  onProPrompt:(feature:string)=>void;
  onRequestLocationPermission?:(source:string)=>Promise<boolean>;
}) {
  const {tr,language} = useI18n();
  const DOW=language==='ja'?['日','月','火','水','木','金','土']:language==='ko'?DAY_NAMES_KO:language==='zh-TW'?DAY_NAMES_ZH_TW:language==='es'?DAY_NAMES_ES:language==='pt'?DAY_NAMES_PT:language==='vi'?DAY_NAMES_VI:language==='th'?DAY_NAMES_TH:language==='id'?DAY_NAMES_ID:DAY_NAMES_EN;
  const [editing,setEditing]=useState<ForgetAlertDraft|null>(null);
  const [adding,setAdding]=useState(false);
  const [mapMode,setMapMode]=useState(false);
  const [mapCenter,setMapCenter]=useState<{lat:number;lng:number}|null>(null);
  const [locating,setLocating]=useState(false);
  const [itemInput,setItemInput]=useState('');
  const [permError,setPermError]=useState<string|null>(null);
  const [customDayOpen,setCustomDayOpen]=useState(false);
  const savingEditingRef=useRef(false);
  // 登録済みアラートが有効なまま、設定後に位置情報/通知の許可を取り消された場合に気づけるよう、
  // 画面を開くたびに現在の許可状態を確認する（ShopLocationPanelと同じパターン）
  const [permStatus,setPermStatus]=useState<{location:string;notifications:string}|null>(null);
  useEffect(()=>{ checkGeofencePermissions().then(setPermStatus); },[]);

  // 2件目以降の登録・有効化はPRO限定（1件までは無料）。作成順（配列の並び順）で判定する
  const isLockedByPlan=(idx:number)=>!isPremium&&idx>0;

  const fmtDays=(days:number[])=>{
    if(days.length===7) return tr('everyDayLabel');
    if(days.length===2&&days.includes(0)&&days.includes(6)) return tr('weekendLabel');
    if(days.length===5&&!days.includes(0)&&!days.includes(6)) return tr('weekdayLabel');
    return [...days].sort((a,b)=>a-b).map(d=>DOW[d]).join(language==='ja'?'・':', ');
  };
  // 文章の空欄に表示する曜日プリセット名（毎日/平日/休日に一致しなければカスタム扱い）
  // 内部の比較用の値は言語に関わらず日本語文字列のまま保持し、表示だけpresetLabel()で翻訳する
  const dayPreset=(days:number[]):'毎日'|'平日'|'休日'|'カスタム'=>{
    const s=[...days].sort((a,b)=>a-b).join(',');
    if(s==='0,1,2,3,4,5,6') return '毎日';
    if(s==='1,2,3,4,5') return '平日';
    if(s==='0,6') return '休日';
    return 'カスタム';
  };
  const presetLabel=(p:'毎日'|'平日'|'休日'|'カスタム')=>
    p==='毎日'?tr('everyDayLabel'):p==='平日'?tr('weekdayLabel'):p==='休日'?tr('dayOffLabel'):tr('customLabel');
  const applyDayPreset=(p:'毎日'|'平日'|'休日'|'カスタム')=>{
    if(!editing) return;
    if(p==='毎日'){ setEditing({...editing,weekdays:[0,1,2,3,4,5,6]}); setCustomDayOpen(false); }
    else if(p==='平日'){ setEditing({...editing,weekdays:[1,2,3,4,5]}); setCustomDayOpen(false); }
    else if(p==='休日'){ setEditing({...editing,weekdays:[0,6]}); setCustomDayOpen(false); }
    else setCustomDayOpen(true);
  };
  // 保存前に表示する文章形式のプレビュー（入力フォームとは別に、確認だけを担う）。
  // 時間帯を指定していない（終日）場合は「の終日に」という不自然な言い回しを避け、
  // 曜日だけを述べる形にする
  const previewText=(d:ForgetAlertDraft)=>{
    const day=dayPreset(d.weekdays)==='カスタム'?fmtDays(d.weekdays):presetLabel(dayPreset(d.weekdays));
    const place=d.name||tr('previewNoPlace');
    const items=d.items.length>0?d.items.join((language==='ja'||language==='zh-TW')?'、':', '):tr('previewNoItems');
    const itemsBody=tr('previewCheckItemsBody').replace('{items}',()=>items);
    if(language==='en'){
      const timeClause=d.timeStart&&d.timeEnd?` from ${d.timeStart} to ${d.timeEnd}`:'';
      const triggerClause=d.trigger==='enter'?`you arrive at ${place}`:`you leave ${place}`;
      return `On ${day}${timeClause}, when ${triggerClause}, check:\n${itemsBody}`;
    }
    const triggerLabel=(d.trigger==='enter'?tr('forgetAlertArriveLabel'):tr('forgetAlertLeaveLabel')).replace('{place}',()=>place);
    if(language==='ko'){
      const dayClause=d.timeStart&&d.timeEnd?`${day} ${d.timeStart}~${d.timeEnd}에`:`${day},`;
      return `${dayClause} ${triggerLabel},\n${itemsBody}`;
    }
    if(language==='zh-TW'){
      const dayClause=d.timeStart&&d.timeEnd?`${day}的${d.timeStart}〜${d.timeEnd}`:`${day}，`;
      return `${dayClause}${triggerLabel}，\n${itemsBody}`;
    }
    const dayClause=d.timeStart&&d.timeEnd?`${day}の${d.timeStart}〜${d.timeEnd}に`:`${day}、`;
    return `${dayClause}${triggerLabel}、\n${itemsBody}`;
  };

  const cancelEdit=()=>{
    savingEditingRef.current=false;
    setEditing(null);setAdding(false);setMapMode(false);setMapCenter(null);
    setPermError(null);setItemInput('');setCustomDayOpen(false);
  };
  const startAdd=()=>{
    setEditing({id:uid(),name:'',location:null,radius:300,trigger:'exit',weekdays:[1,2,3,4,5],timeStart:'',timeEnd:'',enabled:true,items:[]});
    setAdding(true);
    setItemInput('');setPermError(null);setCustomDayOpen(false);
  };
  const startEdit=(a:ForgetAlert)=>{
    setEditing({...a,trigger:a.trigger??'exit'}); setAdding(false); setItemInput(''); setPermError(null);
    setCustomDayOpen(dayPreset(a.weekdays)==='カスタム');
  };

  const useCurrentLocation=()=>{
    setLocating(true);
    getCurrentCoords(10000).then(loc=>{
      setLocating(false);
      if(!loc){ setPermError(tr('couldNotGetLocation')); return; }
      setMapCenter(loc);
      setMapMode(true);
    });
  };
  const pickLocation=(loc:{name:string;lat:number;lng:number})=>{
    if(!editing) return;
    setEditing({...editing, location:loc, name:editing.name||loc.name});
  };
  const toggleDay=(i:number)=>{
    if(!editing) return;
    setEditing({...editing,weekdays:editing.weekdays.includes(i)?editing.weekdays.filter(x=>x!==i):[...editing.weekdays,i]});
  };
  const addItem=()=>{
    const v=itemInput.trim();
    if(!v||!editing||editing.items.includes(v)){ setItemInput(''); return; }
    setEditing({...editing,items:[...editing.items,v]});
    setItemInput('');
  };
  const removeItem=(v:string)=>{ if(editing) setEditing({...editing,items:editing.items.filter(x=>x!==v)}); };

  const saveEditing=async()=>{
    if(!editing||!editing.location||!editing.name.trim()||editing.weekdays.length===0||editing.items.length===0) return;
    if(adding&&!isPremium&&alerts.length>=1){ onProPrompt(tr('proFeatureForgetAlerts')); return; }
    if(savingEditingRef.current) return;
    savingEditingRef.current=true;
    const ok=await (onRequestLocationPermission?onRequestLocationPermission('forget_alert'):ensureGeofencePermission('forget_alert'));
    if(!ok){ savingEditingRef.current=false; setPermError(tr('forgetAlertLocationPermError')); return; }
    const toSave:ForgetAlert={...editing,name:editing.name.trim(),location:editing.location};
    if(adding){ onChange([...alerts,toSave]); logAnalyticsEvent('location_notification_created',{radius:toSave.radius}); }
    else onChange(alerts.map(a=>a.id===toSave.id?toSave:a));
    cancelEdit();
  };
  const del=(id:string)=>onChange(alerts.filter(a=>a.id!==id));
  const [deleteId,setDeleteId]=useState<string|null>(null);
  const toggleEnabled=(id:string)=>{
    const idx=alerts.findIndex(a=>a.id===id);
    if(idx>=0&&!alerts[idx].enabled&&isLockedByPlan(idx)){ onProPrompt(tr('proFeatureForgetAlerts')); return; }
    onChange(alerts.map(a=>a.id===id?{...a,enabled:!a.enabled}:a));
  };

  // locationが'limited'（Appの使用中のみ許可）はバックグラウンドのジオフェンス監視には不十分なため、
  // 明確な拒否(denied)と同様に案内する。有効なアラートが無ければ表示する意味が無いので絞り込む
  const permDenied = permStatus!==null && alerts.some(a=>a.enabled) &&
    (permStatus.location==='denied'||permStatus.location==='limited'||permStatus.notifications==='denied');

  return (
    <div className="pb-6">
      <div className="flex items-center justify-between mb-3 mt-4">
        <p className="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
          {tr('rowForgetAlertTitle')}
          {!isPremium&&<span className="inline-flex items-center gap-0.5 border border-gray-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-gray-400 leading-none tracking-wide">★ PRO</span>}
        </p>
        <button onClick={startAdd}
          className="flex items-center gap-1 px-3 py-1.5 bg-[var(--c-primary)] text-white rounded-xl text-sm font-semibold">
          <AppIcons.plus size={14}/>{tr('addButton')}
        </button>
      </div>
      {!isPremium&&<p className="text-xs text-gray-400 px-1 mb-3">{tr('forgetAlertFreeLimitNote')}</p>}
      {permDenied&&(
        <div className="bg-amber-50 rounded-2xl px-4 py-3 mb-3 flex items-start gap-2">
          <AppIcons.location size={16} className="text-amber-500 shrink-0 mt-0.5"/>
          <div className="flex-1 min-w-0">
            <p className="text-xs text-amber-700 leading-relaxed mb-2">{tr('permissionBannerText')}</p>
            <button onClick={()=>openAppSettings()}
              className="px-3 py-1.5 bg-amber-100 text-amber-800 rounded-lg text-xs font-semibold active:bg-amber-200">
              {tr('openSettingsAppButton')}
            </button>
          </div>
        </div>
      )}
      {alerts.length===0&&(
        <p className="text-sm text-gray-400 text-center py-8">{tr('noAlertsYet')}</p>
      )}
      <div className="space-y-2">
        {alerts.map((a,i)=>{
          const locked=isLockedByPlan(i);
          return (
          <div key={a.id} className="bg-white rounded-2xl shadow-sm px-4 py-3">
            <div className="flex items-center gap-3">
              <AppIcons.backpack size={16} className={a.enabled?'text-[var(--c-primary)]':'text-gray-300'}/>
              <button onClick={()=>startEdit(a)} className="flex-1 min-w-0 text-left">
                <p className="text-sm font-medium text-gray-800 truncate">{((a.trigger??'exit')==='enter'?tr('forgetAlertArriveLabel'):tr('forgetAlertLeaveLabel')).replace('{place}',()=>a.name)}</p>
                <p className="text-xs text-gray-400">{fmtDays(a.weekdays)}{a.timeStart&&a.timeEnd?` ${a.timeStart}〜${a.timeEnd}`:''}・{a.radius??200}m</p>
              </button>
              {locked&&<AppIcons.star size={12} className="text-gray-300 shrink-0"/>}
              <button onClick={()=>toggleEnabled(a.id)}
                className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${a.enabled?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
                <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${a.enabled?'left-[18px]':'left-0.5'}`}/>
              </button>
              <button onClick={()=>setDeleteId(a.id)} className="text-gray-300 active:text-[#D97A7A] shrink-0">
                <AppIcons.trash size={16}/>
              </button>
            </div>
            {a.items.length>0&&(
              <div className="flex flex-wrap gap-1.5 mt-2.5 pl-7">
                {a.items.map(it=>(
                  <span key={it} className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{it}</span>
                ))}
              </div>
            )}
          </div>
        );})}
      </div>

      {deleteId&&(
        <div className="fixed inset-0 z-[110] bg-black/40 flex items-center justify-center p-4" onClick={()=>setDeleteId(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md mx-auto p-5" onClick={e=>e.stopPropagation()}>
            <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteAlertConfirmTitle')}</p>
            <p className="text-center text-[13px] text-gray-400 mb-6">{tr('cantUndoBody')}</p>
            <div className="flex gap-2">
              <button onClick={()=>setDeleteId(null)}
                className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
              <button onClick={()=>{del(deleteId);setDeleteId(null);}}
                className="flex-1 py-3 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
            </div>
          </div>
        </div>
      )}

      {editing&&(
        <div className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4" onClick={cancelEdit}>
          <div className="bg-white w-full max-w-md mx-auto rounded-3xl max-h-[85vh] overflow-y-auto p-4" onClick={e=>e.stopPropagation()}>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">{tr('createForgetAlertTitle')}</p>

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('placeSectionLabel')}</p>
            <input value={editing.name} onChange={e=>setEditing({...editing,name:e.target.value})}
              placeholder={tr('placeNamePlaceholder')}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 mb-2"/>
            {editing.location&&(
              <div className="flex items-center gap-2 bg-gray-50 rounded-xl px-3 py-2 mb-2">
                <AppIcons.location size={14} className="text-gray-400 shrink-0"/>
                <p className="flex-1 text-sm text-gray-700 truncate">{editing.location.name}</p>
              </div>
            )}
            <div className="flex gap-2 mb-3">
              <button onClick={()=>{setMapCenter(editing.location?{lat:editing.location.lat,lng:editing.location.lng}:null);setMapMode(true);}}
                className="flex-1 py-2 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">{tr('pickOnMapButton')}</button>
              <button onClick={useCurrentLocation} disabled={locating}
                className="flex-1 py-2 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200 disabled:opacity-40">
                {locating?tr('gettingLocationLabel'):tr('useCurrentLocationShortButton')}
              </button>
            </div>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('notifyRadiusSectionLabel')}</p>
            <div className="flex gap-2 mb-4">
              {([100,300,500] as const).map(r=>(
                <button key={r} onClick={()=>setEditing({...editing,radius:r})}
                  className={`flex-1 py-2 rounded-xl text-sm font-semibold transition-colors ${editing.radius===r?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                  {r}m
                </button>
              ))}
            </div>

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('conditionSectionLabel')}</p>
            <div className="flex gap-2 mb-4">
              <button onClick={()=>setEditing({...editing,trigger:'enter'})}
                className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${editing.trigger==='enter'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                {tr('arriveOptionLabel')}
              </button>
              <button onClick={()=>setEditing({...editing,trigger:'exit'})}
                className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${editing.trigger==='exit'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                {tr('leaveOptionLabel')}
              </button>
            </div>

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('dowSectionLabel')}</p>
            <div className="flex gap-2 flex-wrap mb-3">
              {(['毎日','平日','休日','カスタム'] as const).map(p=>(
                <button key={p} onClick={()=>applyDayPreset(p)}
                  className={`px-3 py-1.5 rounded-full text-sm font-semibold ${dayPreset(editing.weekdays)===p||(p==='カスタム'&&customDayOpen&&dayPreset(editing.weekdays)!=='カスタム')?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>{presetLabel(p)}</button>
              ))}
            </div>
            {(dayPreset(editing.weekdays)==='カスタム'||customDayOpen)&&(
              <div className="flex gap-2 flex-wrap mb-4">
                {DOW.map((d,i)=>(
                  <button key={i} onClick={()=>toggleDay(i)}
                    className={`w-9 h-9 rounded-full text-sm font-semibold transition-colors ${editing.weekdays.includes(i)?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                    {d}
                  </button>
                ))}
              </div>
            )}

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('timeRangeOptionalLabel')}</p>
            <div className="flex items-center gap-2 mb-1">
              <input type="time" value={editing.timeStart??''} onChange={e=>setEditing({...editing,timeStart:e.target.value})}
                className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              <span className="text-gray-300">〜</span>
              <input type="time" value={editing.timeEnd??''} onChange={e=>setEditing({...editing,timeEnd:e.target.value})}
                className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              {(editing.timeStart||editing.timeEnd)&&(
                <button onClick={()=>setEditing({...editing,timeStart:'',timeEnd:''})} className="text-xs text-gray-400 px-1 shrink-0">{tr('clearButton')}</button>
              )}
            </div>
            <p className="text-[11px] text-gray-300 mb-4">{tr('allDayNote')}</p>

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('itemsSectionLabel')}</p>
            <div className="flex gap-2 mb-2">
              <input value={itemInput} onChange={e=>setItemInput(e.target.value)}
                onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();addItem();}}}
                placeholder={tr('itemsPlaceholder')}
                className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              <button onClick={addItem} disabled={!itemInput.trim()}
                className="px-4 py-2 bg-gray-100 rounded-xl text-sm font-semibold text-gray-700 shrink-0 disabled:opacity-40">{tr('addButton')}</button>
            </div>
            {editing.items.length>0&&(
              <div className="flex flex-wrap gap-1.5 mb-4">
                {editing.items.map(it=>(
                  <span key={it} className="inline-flex items-center gap-1 bg-gray-100 text-gray-600 text-xs font-medium px-2.5 py-1 rounded-full">
                    {it}<button onClick={()=>removeItem(it)} className="opacity-60 leading-none ml-0.5">×</button>
                  </span>
                ))}
              </div>
            )}

            <div className="h-px bg-gray-100 mb-4"/>

            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">{tr('previewSectionLabel')}</p>
            <div className="bg-gray-50 rounded-2xl p-4 mb-4">
              <p className="text-sm text-gray-800 leading-relaxed whitespace-pre-line">{previewText(editing)}</p>
            </div>

            {permError&&<p className="text-xs text-[#D97A7A] mb-3">{permError}</p>}

            <div className="flex gap-2">
              <button onClick={cancelEdit}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
                {tr('cancelButton')}
              </button>
              <button onClick={saveEditing}
                disabled={!editing.location||!editing.name.trim()||editing.weekdays.length===0||editing.items.length===0}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white active:opacity-80 disabled:opacity-40">
                {adding?tr('registerButton'):tr('taskModalSave')}
              </button>
            </div>
          </div>
        </div>
      )}

      {editing&&mapMode&&(
        <div className="fixed inset-0 z-[110] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>{setMapMode(false);setMapCenter(null);}}>
          <div className="bg-white w-full max-w-md mx-auto rounded-t-3xl lg:rounded-b-3xl p-4" onClick={e=>e.stopPropagation()}>
            <ShopMapPicker
              initialCenter={mapCenter??{lat:35.681236,lng:139.767125}}
              onConfirm={loc=>{pickLocation(loc);setMapMode(false);setMapCenter(null);}}
              onCancel={()=>{setMapMode(false);setMapCenter(null);}}/>
          </div>
        </div>
      )}
    </div>
  );
}

// ── BottomTabs ────────────────────────────────────────────────────────────────

function BottomTabs({activeTab,onSwitchTab,onClose,tasks,shopItems,pendingCount,shopPending,
  onToggle,onEdit,onAddShop,onToggleShop,onDeleteShop,onEditShop,onReorderLater,shopNotifSettings,onShopNotifSettings,
  shopLocations,onShopLocations,isPremium,onOpenPro,
  notificationsEnabled,onEnableNotifications,isDesktop,customTabs,
  currentDate,globalTags,onOpenTagSettings,atLocationLimit,onOpenBulkInput,onSaveDockedTask,dockedFormKey,
  onRequestLocationPermission,onViewFollowUp
}:{
  activeTab:'later'|'shop'; onSwitchTab:(t:'later'|'shop')=>void; onClose:()=>void;
  tasks:Task[]; shopItems:ShopItem[]; pendingCount:number; shopPending:number;
  onToggle:(id:string)=>void; onEdit:(t:Task)=>void;
  onAddShop:(n:string)=>void; onToggleShop:(id:string)=>void; onDeleteShop:(id:string)=>void; onEditShop:(id:string,name:string)=>void;
  onReorderLater:(orderedIds:string[])=>void;
  shopNotifSettings:ShopNotifSetting[]; onShopNotifSettings:(s:ShopNotifSetting[])=>void;
  shopLocations:ShopLocation[]; onShopLocations:(l:ShopLocation[])=>void;
  isPremium:boolean; onOpenPro:()=>void;
  notificationsEnabled?:boolean; onEnableNotifications?:()=>void;
  isDesktop?:boolean; customTabs?:CustomTab[];
  currentDate?:string; globalTags?:TagDef[]; onOpenTagSettings?:()=>void; atLocationLimit?:boolean;
  onOpenBulkInput?:()=>void; onSaveDockedTask?:(data:Omit<Task,'id'>[])=>void; dockedFormKey?:number;
  onRequestLocationPermission?:(source:string)=>Promise<boolean>;
  onViewFollowUp?:(t:Task)=>void;
}) {
  const {tr,language} = useI18n();
  const [shopInput,setShopInput] = useState('');
  const [sortDir,setSortDir]     = useState<null|'asc'|'desc'>(null);
  // 「あとでやる」のファイルタブ別グループ分け（PC版のみ）。既存のヘッダーファイルタブで既に
  // activeCategoryによる絞り込みが行われている（filteredTasks経由）ため、ここでのグループ分けは
  // 「すべて」選択時に複数カテゴリが混在するケースでのみ意味を持つ
  const [groupByCategory,setGroupByCategory] = useState(false);
  const [collapsedGroups,setCollapsedGroups] = useState<Set<string>>(new Set());
  const toggleGroupCollapse=(key:string)=>setCollapsedGroups(prev=>{const next=new Set(prev); if(next.has(key)) next.delete(key); else next.add(key); return next;});
  const [shopSortDir,setShopSortDir] = useState<null|'asc'|'desc'>(null);
  const [showShopNotif,setShowShopNotif] = useState(false);
  const [locProPrompt,setLocProPrompt] = useState<string|null>(null);
  // 「あとでやる」一覧の並び替えは専用ポップアップ（ReorderLaterPopup）で行う。
  // 一覧内で直接ドラッグする方式は、長押しでの並び替え開始とタップでの編集開始の判定が
  // 実機で不安定になりやすかったため撤去した
  const [showReorderPopup,setShowReorderPopup] = useState(false);
  const [editingShopItem,setEditingShopItem] = useState<ShopItem|null>(null);
  const swX=useRef(0), swY=useRef(0);
  const tabs:('later'|'shop')[]=['later','shop'];
  const onSheetSwipe=(e:React.TouchEvent)=>{
    const dx=e.changedTouches[0].clientX-swX.current;
    const dy=e.changedTouches[0].clientY-swY.current;
    if(dy>60&&Math.abs(dy)>Math.abs(dx)){onClose();return;}
    if(Math.abs(dx)>70&&Math.abs(dx)>Math.abs(dy)){
      const idx=tabs.indexOf(activeTab);
      if(dx<0&&idx<1) onSwitchTab('shop');
      else if(dx>0&&idx>0) onSwitchTab('later');
    }
  };

  const addShop = () => { const v=shopInput.trim(); if(!v) return; onAddShop(v); setShopInput(''); };

  const laterTasks  = tasks.filter(t=>t.isLater);
  const laterPending= laterTasks.filter(t=>!t.completed);
  // 時間指定・繰り返しタスクも今日完了した分はここに含める（完了にしても
  // どこにも表示されなくなる不具合の修正。「あとでやる」以外は日付で絞り込む）
  const otherDoneToday = tasks.filter(t=>!t.isLater&&t.startTime&&t.completed&&t.date===todayStr());
  const laterDone   = [...laterTasks.filter(t=>t.completed),...otherDoneToday];

  // 経過確認フォローアップで自動生成されたタスクは、通常の「あとでやる」とは別の専用セクションに表示する
  const followUpLater = laterPending.filter(t=>t.followUpSourceId);
  const regularLaterPending = laterPending.filter(t=>!t.followUpSourceId);
  const followUpLaterSorted = [...followUpLater].sort((a,b)=>{
    const cmp=(a.followUpRevealAt??'').localeCompare(b.followUpRevealAt??'');
    return sortDir!=='desc'?cmp:-cmp;
  });

  // Pinned tasks always appear first, then sorted by sortDir within the group
  const normalLater = (() => {
    const pinned  = regularLaterPending.filter(t=>t.pinned);
    const normal  = regularLaterPending.filter(t=>!t.pinned);
    const ordered = sortDir!=='desc' ? normal : [...normal].reverse();
    return [...pinned,...ordered];
  })();
  const pinnedLater    = normalLater.filter(t=>t.pinned);
  const nonPinnedLater = normalLater.filter(t=>!t.pinned);

  // ファイルタブ順にグループ化し、どのタブにも属さないタスクは最後に「未分類」としてまとめる
  const laterGroups = !groupByCategory ? null : (()=>{
    const groups:{id:string|null;name:string;tasks:Task[]}[] = [];
    (customTabs??[]).forEach(tab=>{
      const ts=nonPinnedLater.filter(t=>t.category===tab.id);
      if(ts.length>0) groups.push({id:tab.id,name:tab.name,tasks:ts});
    });
    const uncategorized=nonPinnedLater.filter(t=>!t.category||!(customTabs??[]).find(ct=>ct.id===t.category));
    if(uncategorized.length>0) groups.push({id:null,name:tr('uncategorizedGroupLabel'),tasks:uncategorized});
    return groups;
  })();

  const laterRecDateLabel=(d:string):string=>{
    const dt=new Date(d+'T12:00:00');
    const m=dt.getMonth()+1, day=dt.getDate();
    const date=language==='en'?`${MONTH_NAMES_EN[dt.getMonth()].slice(0,3)} ${day}`
      :language==='ko'?`${m}월 ${day}일`
      :language==='es'?`${day} de ${MONTH_NAMES_ES[dt.getMonth()]}`
      :language==='pt'?`${day} de ${MONTH_NAMES_PT[dt.getMonth()]}`
      :language==='vi'?`${day} tháng ${m}`
      :language==='th'?`${day} ${MONTH_NAMES_TH[dt.getMonth()]}`
      :language==='id'?`${day} ${MONTH_NAMES_ID[dt.getMonth()]}`
      :`${m}月${day}日`;
    return tr('laterRecurringDateLabel').replace('{date}',date);
  };
  const renderLaterRowContent=(t:Task)=>{
    const LaterIc=getTaskIcon(t.icon||defaultIconKey(t.name));
    return (
      <>
        <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{background:t.color||'color-mix(in srgb, var(--c-primary) 15%, white)'}}>
          <LaterIc size={14} className={t.color?'text-white':'text-[var(--c-primary)]'}/>
        </div>
        <div className="flex-1 min-w-0" onClick={()=>{if(t.followUpSourceId&&onViewFollowUp){onViewFollowUp(t);}else{onEdit(t);}}}>
          {t.recurrence&&t.date&&<p className="text-xs text-gray-400">{laterRecDateLabel(t.date)}</p>}
          {!t.recurrence&&(t.duration??0)>0&&<p className="text-xs text-gray-400">{durLabel(t.duration??0,language)}</p>}
          <p className="text-sm font-semibold text-gray-900">{t.name}</p>
          {t.followUpSourceId&&(()=>{
            const src=tasks.find(x=>x.id===t.followUpSourceId);
            return src?(
              <button onClick={e=>{e.stopPropagation();onEdit(src);}}
                className="text-[11px] text-gray-400 font-semibold mt-0.5 flex items-center gap-1 max-w-full text-left active:text-gray-600">
                <AppIcons.link size={10} className="shrink-0"/><span className="truncate">{src.name}</span>
              </button>
            ):null;
          })()}
          {t.deadlineAt&&(
            <p className={`text-[11px] font-semibold mt-0.5 flex items-center gap-1 ${deadlineLabelColor(t.deadlineAt)}`}>
              <AppIcons.deadline size={10}/>{deadlineRemainLabel(t.deadlineAt,language)}
            </p>
          )}
          {t.locationNotify&&t.location&&(
            <p className="text-[11px] text-gray-400 font-semibold mt-0.5 flex items-center gap-1">
              <AppIcons.location size={10}/><span className="truncate">{t.location.name}</span>
            </p>
          )}
        </div>
        {(t.postponedCount??0)>0&&(
          <span className="flex items-center gap-0.5 text-xs text-gray-400 font-semibold shrink-0"><AppIcons.postponed size={11}/>{t.postponedCount}</span>
        )}
        <button onClick={()=>onToggle(t.id)} className="w-6 h-6 rounded-full border-2 border-gray-300 shrink-0"/>
      </>
    );
  };

  const scheduledRaw = tasks.filter(t=>!t.isLater&&t.startTime&&!t.completed&&!t.recurrence&&t.date===todayStr())
    .sort((a,b)=>{
      const cmp=a.date.localeCompare(b.date)||toMin(a.startTime!)-toMin(b.startTime!);
      return sortDir!=='desc'?cmp:-cmp;
    });

  // Recurring tasks grouped (one row per series)
  const recurringMap = new Map<string,Task>();
  tasks.filter(t=>!t.isLater&&t.startTime&&!t.completed&&t.recurrence&&t.date>=todayStr())
  .forEach(t=>{
    const key=`${t.name}||${t.recurrence}||${t.startTime??''}`;
    if(!recurringMap.has(key)) recurringMap.set(key,t);
  });
  const recurringGroups=[...recurringMap.values()].sort((a,b)=>{
    const cmp=(a.startTime??'').localeCompare(b.startTime??'')||a.name.localeCompare(b.name);
    return sortDir==='asc'?cmp:-cmp;
  });

  const shopPendingItems=[...shopItems.filter(i=>!i.checked)].sort((a,b)=>shopSortDir!=='desc'?a.name.localeCompare(b.name,'ja'):b.name.localeCompare(a.name,'ja'));
  const shopDoneItems=shopItems.filter(i=>i.checked);


  {/* デスクトップでは背景オーバーレイなしの常時表示サイドバーとして描画する
      （タブバー以降のJSXは完全に共通。外側2枚のラッパーのクラス/ハンドラだけを分岐させる） */}
  return (
    <>
    <div className={isDesktop?"fixed right-0 top-0 bottom-0 z-40":"fixed inset-0 z-50 flex flex-col bg-black/20"} onClick={isDesktop?undefined:onClose}>
      {!isDesktop&&<div className="flex-1"/>}
      <div className={isDesktop?"bg-white w-[380px] h-full border-l border-gray-200 flex flex-col shadow-2xl":"bg-white w-full max-w-md mx-auto rounded-t-3xl max-h-[85vh] flex flex-col shadow-2xl"}
        onClick={isDesktop?undefined:e=>e.stopPropagation()}
        onTouchStart={isDesktop?undefined:e=>{swX.current=e.touches[0].clientX;swY.current=e.touches[0].clientY;}}
        onTouchEnd={isDesktop?undefined:onSheetSwipe}>
        {!isDesktop&&(
        <button onClick={onClose} className="flex items-center justify-center pt-3 pb-2 w-full shrink-0 active:opacity-60">
          <div className="w-12 h-1.5 bg-gray-300 rounded-full"/>
        </button>
        )}
        {/* Tab bar */}
        <div className="flex border-b border-gray-100 shrink-0 mt-1">
          {([['later',tr('laterTabLabel'),pendingCount],['shop',tr('shopTabLabel'),shopPending]] as const).map(([t,label,cnt])=>(
            <button key={t} onClick={()=>onSwitchTab(t)}
              className={`flex-1 py-3 text-sm font-semibold flex items-center justify-center gap-1.5 border-b-2 transition-colors ${activeTab===t?'border-[var(--c-primary)] text-gray-900':'border-transparent text-gray-400'}`}>
              {label}
              {cnt>0&&<span className="text-[11px] bg-[var(--c-primary)] text-white min-w-[18px] h-[18px] rounded-full flex items-center justify-center font-bold px-1">{cnt}</span>}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-hidden" style={{display:'grid',gridTemplateColumns:'1fr',gridTemplateRows:'1fr'}}>
        {/* ── あとでやる tab ── */}
          <div className={`flex flex-col min-w-0 ${activeTab==='later'?'':'invisible pointer-events-none'}`} style={{gridArea:'1/1'}}>
          <div className={`overflow-y-auto px-4 ${isDesktop?'flex-[1_1_50%]':'flex-1'}`} style={{paddingBottom:isDesktop?'1rem':'calc(5.5rem + env(safe-area-inset-bottom))'}}>
            <div className="flex items-center justify-between pt-3 pb-2">
              <h3 className="text-sm font-bold text-gray-900">
                {tr('laterTabLabel')}
                {pendingCount>0&&<span className="ml-1.5 text-gray-400 font-normal">{pendingCount}</span>}
              </h3>
              <div className="flex items-center gap-1.5">
                {isDesktop&&(customTabs??[]).length>0&&(
                  <button onClick={()=>setGroupByCategory(v=>!v)}
                    className={`w-8 h-8 rounded-xl flex items-center justify-center transition-colors ${groupByCategory?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-500 active:bg-gray-200'}`}>
                    <AppIcons.group size={15}/>
                  </button>
                )}
                {nonPinnedLater.length>1&&(
                  <button onClick={()=>setShowReorderPopup(true)}
                    className="w-8 h-8 rounded-xl flex items-center justify-center bg-gray-100 text-gray-500 active:bg-gray-200">
                    <AppIcons.reorder size={15}/>
                  </button>
                )}
                <button onClick={()=>setSortDir(d=>d===null?'asc':d==='asc'?'desc':'asc')}
                  className="w-8 h-8 rounded-xl flex items-center justify-center bg-[var(--c-primary)] text-white transition-colors">
                  {sortDir===null?<AppIcons.clock size={16}/>:sortDir==='asc'?<AppIcons.sortAsc size={16}/>:<AppIcons.sortDesc size={16}/>}
                </button>
              </div>
            </div>

            {/* あとでやる section */}
            {normalLater.length>0&&(
              <div className="mb-1">
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="text-xs text-gray-400">≡</span>
                  <span className="text-xs text-gray-400 font-medium">{tr('laterSectionLabel').replace('{n}',String(normalLater.length))}</span>
                </div>
                <div className="space-y-2">
                  {pinnedLater.map(t=>(
                    <div key={t.id} className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3 select-none">
                      {renderLaterRowContent(t)}
                    </div>
                  ))}
                  {!laterGroups&&nonPinnedLater.map(t=>(
                    <div key={t.id} className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3">
                      {renderLaterRowContent(t)}
                    </div>
                  ))}
                </div>
                {laterGroups&&laterGroups.map(g=>{
                  const gKey=g.id??'__uncategorized__';
                  const collapsed=collapsedGroups.has(gKey);
                  return (
                    <div key={gKey} className="mt-3">
                      <button onClick={()=>toggleGroupCollapse(gKey)} className="w-full flex items-center justify-between px-0.5 mb-1.5">
                        <p className="text-[11px] text-gray-400 font-semibold">{g.name}<span className="ml-1.5 text-gray-300">{g.tasks.length}</span></p>
                        <AppIcons.caretDown size={11} className={`text-gray-300 transition-transform ${collapsed?'-rotate-90':''}`}/>
                      </button>
                      {!collapsed&&(
                        <div className="space-y-2">
                          {g.tasks.map(t=>(
                            <div key={t.id} className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3">
                              {renderLaterRowContent(t)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 経過確認 section（経過確認フォローアップで自動生成されたタスク専用） */}
            {followUpLaterSorted.length>0&&(
              <div className="mt-3">
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="text-xs text-gray-400">↻</span>
                  <span className="text-xs text-gray-400 font-medium">{tr('followUpSectionLabel').replace('{n}',String(followUpLaterSorted.length))}</span>
                </div>
                <div className="space-y-2">
                  {followUpLaterSorted.map(t=>(
                    <div key={t.id} className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3">
                      {renderLaterRowContent(t)}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 時間指定 section */}
            {scheduledRaw.length>0&&(
              <div className="mt-3">
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="text-xs text-gray-400">⊙</span>
                  <span className="text-xs text-gray-400 font-medium">{tr('scheduledSectionLabel').replace('{n}',String(scheduledRaw.length))}</span>
                </div>
                <div className="space-y-2">
                  {scheduledRaw.map(t=>{
                    const SchedIc=getTaskIcon(t.icon||defaultIconKey(t.name));
                    return (
                    <div key={t.id} className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3">
                      <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{background:t.color||'color-mix(in srgb, var(--c-primary) 15%, white)'}}>
                        <SchedIc size={14} className={t.color?'text-white':'text-[var(--c-primary)]'}/>
                      </div>
                      <div className="flex-1 min-w-0" onClick={()=>onEdit(t)}>
                        <p className="text-xs text-gray-400">{t.date.slice(5).replace('-','/')} {t.startTime}</p>
                        <p className="text-sm font-semibold text-gray-900">{t.name}</p>
                      </div>
                      {t.noComplete ? (
                        <div className="w-6 h-6 flex items-center justify-center shrink-0"><span className="w-2 h-2 rounded-full bg-gray-300"/></div>
                      ) : (
                        <button onClick={()=>onToggle(t.id)} className="w-6 h-6 rounded-full border-2 border-gray-300 shrink-0"/>
                      )}
                    </div>
                  );})}
                </div>
              </div>
            )}

            {/* 繰り返し section */}
            {recurringGroups.length>0&&(
              <div className="mt-3">
                <div className="flex items-center gap-1.5 mb-2">
                  <AppIcons.repeat size={12} className="text-gray-400"/>
                  <span className="text-xs text-gray-400 font-medium">{tr('recurringSectionLabel').replace('{n}',String(recurringGroups.length))}</span>
                </div>
                <div className="space-y-2">
                  {recurringGroups.map(t=>{
                    const RecIc=getTaskIcon(t.icon||defaultIconKey(t.name));
                    return (
                    <div key={`${t.name}||${t.recurrence}||${t.startTime??''}`}
                      className="flex items-center gap-2.5 bg-white border border-gray-100 rounded-2xl shadow-sm px-3 py-3"
                      onClick={()=>onEdit(t)}>
                      <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{background:t.color||'color-mix(in srgb, var(--c-primary) 15%, white)'}}>
                        <RecIc size={14} className={t.color?'text-white':'text-[var(--c-primary)]'}/>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-gray-400">{recLabel(t,language)}{t.startTime?` ${t.startTime}`:''}</p>
                        <p className="text-sm font-semibold text-gray-900">{t.name}</p>
                      </div>
                    </div>
                  );})}
                </div>
              </div>
            )}

            {/* empty */}
            {normalLater.length===0&&scheduledRaw.length===0&&recurringGroups.length===0&&(
              <div className="py-12 text-center"><AppIcons.sparkle className="mx-auto mb-2 text-gray-300"/><p className="text-sm text-gray-400">{tr('laterEmptyLabel')}</p></div>
            )}

            {/* completed */}
            {laterDone.length>0&&(
              <div className="mt-4">
                <p className="text-xs text-gray-300 pb-2">{tr('laterDoneNotice')}</p>
                <div className="space-y-2">
                  {laterDone.map(t=>(
                    <div key={t.id} className="flex items-center gap-2.5 bg-gray-50 border border-gray-100 rounded-2xl px-3 py-3 opacity-60">
                      <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center shrink-0"><AppIcons.task size={16} className="text-gray-400"/></div>
                      <div className="flex-1"><p className="text-sm font-semibold text-gray-400 line-through">{t.name}</p></div>
                      <button onClick={()=>onToggle(t.id)} className="w-6 h-6 rounded-full border-2 border-[var(--c-primary)] bg-[var(--c-primary)] shrink-0 flex items-center justify-center">
                        <span className="text-white text-[10px] font-bold">✓</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          </div>
          {/* PC版: 右パネル常設のタスク作成フォーム（あとで／時間指定／繰り返しをiOS版と同じ
              モードタブで切り替え可能）。一時的にコンパクトな追加バー+別パネル編集という構成を
              試したが、「右には入力フォームを常設しておきたい、あとで/時間指定/繰り返しを
              iOSと同じく切り替えられるようにしたい」というユーザーの指示で、常設ドッキング
              フォームに戻した（CLAUDE.mdの「右パネル・タスク入力/編集UIの刷新」節を参照） */}
          {isDesktop&&(
            <div className="flex-[1_1_50%] min-w-0 border-t border-gray-100 overflow-hidden">
              <TaskModal key={dockedFormKey} docked task={null} currentDate={currentDate??todayStr()}
                onSave={onSaveDockedTask??(()=>{})} onClose={()=>{}} onBulkInput={onOpenBulkInput}
                globalTags={globalTags??[]} customTabs={customTabs??[]}
                notificationsEnabled={notificationsEnabled} onEnableNotifications={onEnableNotifications}
                isPremium={isPremium} onOpenTagSettings={onOpenTagSettings} onOpenPro={onOpenPro}
                atLocationLimit={atLocationLimit??false} onRequestLocationPermission={onRequestLocationPermission}/>
            </div>
          )}

        {/* ── 買い物 tab ── */}
          <div className={`flex flex-col overflow-hidden ${activeTab==='shop'?'':'invisible pointer-events-none'}`} style={{gridArea:'1/1'}}>
            <div className="px-4 pt-3 pb-2 shrink-0">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-gray-900">{tr('shopTabLabel')}</h3>
                <div className="flex items-center gap-2">
                  <button onClick={()=>setShowShopNotif(v=>!v)}
                    className={`relative h-8 px-3 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition-colors ${showShopNotif?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-500'}`}>
                    <AppIcons.bell size={14}/>
                    <span>{tr('sectionNotifications')}</span>
                    {shopNotifSettings.filter(s=>s.enabled).length>0&&!showShopNotif&&(
                      <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 bg-[var(--c-primary)] rounded-full border-2 border-white"/>
                    )}
                  </button>
                  <button onClick={()=>setShopSortDir(d=>d===null?'asc':d==='asc'?'desc':'asc')}
                    className="w-8 h-8 rounded-xl flex items-center justify-center bg-[var(--c-primary)] text-white transition-colors">
                    {shopSortDir===null?<AppIcons.clock size={16}/>:shopSortDir==='asc'?<AppIcons.sortAsc size={16}/>:<AppIcons.sortDesc size={16}/>}
                  </button>
                </div>
              </div>
              {!showShopNotif&&<div className="flex gap-2">
                <input type="text" value={shopInput} onChange={e=>setShopInput(e.target.value)}
                  onKeyDown={e=>e.key==='Enter'&&addShop()}
                  placeholder={tr('shopAddPlaceholder')}
                  className="flex-1 border border-gray-200 rounded-xl px-3 py-2 text-sm outline-none focus:border-gray-400 bg-gray-50"/>
                <button onClick={addShop} disabled={!shopInput.trim()}
                  className="px-4 py-2 bg-[var(--c-primary)] text-white rounded-xl text-sm font-semibold disabled:opacity-40">{tr('addButton')}</button>
              </div>}
            </div>
            <div className="overflow-y-auto pb-10 flex-1">
              {showShopNotif?(
                <>
                  <ShopNotifPanel settings={shopNotifSettings} onChange={onShopNotifSettings} notificationsEnabled={notificationsEnabled} onEnableNotifications={onEnableNotifications}/>
                  <ShopLocationPanel locations={shopLocations} onChange={onShopLocations} isPremium={isPremium} onProPrompt={setLocProPrompt} onRequestLocationPermission={onRequestLocationPermission}/>
                  {locProPrompt&&<ProGateSheet feature={locProPrompt} onClose={()=>setLocProPrompt(null)} onView={()=>{setLocProPrompt(null);onOpenPro();}}/>}
                </>
              ):shopItems.length===0?(
                <div className="py-12 text-center px-4"><AppIcons.shopping size={40} className="mx-auto mb-2 text-gray-300"/><p className="text-sm text-gray-400">{tr('shopEmptyLabel')}</p></div>
              ):(
                <div className="space-y-2 px-4">
                  {shopPendingItems.map(item=>(
                    <div key={item.id} className="flex items-center gap-3 bg-white border border-gray-100 rounded-2xl shadow-sm px-4 py-3">
                      <button onClick={()=>onToggleShop(item.id)} className="w-5 h-5 rounded border-2 border-gray-300 shrink-0"/>
                      <p className="flex-1 text-sm font-medium text-gray-800">{item.name}</p>
                      <button onClick={()=>setEditingShopItem(item)} className="text-gray-300 shrink-0"><AppIcons.pencil size={16}/></button>
                    </div>
                  ))}
                  {shopDoneItems.length>0&&<>
                    <p className="text-xs text-gray-300 pt-3 pb-1">{tr('shopDoneNotice')}</p>
                    {shopDoneItems.map(item=>(
                      <div key={item.id} className="flex items-center gap-3 bg-gray-50 border border-gray-100 rounded-2xl px-4 py-3 opacity-60">
                        <button onClick={()=>onToggleShop(item.id)} className="w-5 h-5 rounded border-2 border-[var(--c-primary)] bg-[var(--c-primary)] shrink-0 flex items-center justify-center">
                          <span className="text-white text-[10px] font-bold">✓</span>
                        </button>
                        <p className="flex-1 text-sm font-medium text-gray-400 line-through">{item.name}</p>
                        <button onClick={()=>setEditingShopItem(item)} className="text-gray-300 shrink-0"><AppIcons.pencil size={16}/></button>
                      </div>
                    ))}
                  </>}
                </div>
              )}
            </div>
          </div>
        </div>{/* end stacked panels wrapper */}
      </div>
    </div>
    {showReorderPopup&&(
      <ReorderLaterPopup tasks={nonPinnedLater} onSave={ids=>{onReorderLater(ids);setShowReorderPopup(false);}} onClose={()=>setShowReorderPopup(false)}/>
    )}
    {editingShopItem&&(
      <ShopItemEditPopup item={editingShopItem}
        onSave={name=>{onEditShop(editingShopItem.id,name);setEditingShopItem(null);}}
        onDelete={()=>{onDeleteShop(editingShopItem.id);setEditingShopItem(null);}}
        onClose={()=>setEditingShopItem(null)}/>
    )}
    </>
  );
}

// ── ShopItemEditPopup ────────────────────────────────────────────────────────
// 買い物リストの各アイテム右端の鉛筆ボタンから開く編集ポップアップ。旧実装の×ボタン
// （タップ即削除）は誤タップ事故が起きやすいため撤去し、名前編集と削除をこのポップアップに
// まとめた（削除はポップアップ内のボタンから。ユーザー確認済みの設計）
function ShopItemEditPopup({item,onSave,onDelete,onClose}:{item:ShopItem;onSave:(name:string)=>void;onDelete:()=>void;onClose:()=>void;}) {
  const {tr} = useI18n();
  const [name,setName] = useState(item.name);
  return (
    <div className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white w-full max-w-md mx-auto rounded-3xl p-4" onClick={e=>e.stopPropagation()}>
        <input value={name} onChange={e=>setName(e.target.value)} autoFocus
          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 mb-3"/>
        <div className="flex gap-2 mb-2">
          <button onClick={onClose}
            className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
          <button onClick={()=>name.trim()&&onSave(name.trim())} disabled={!name.trim()}
            className="flex-1 py-3 rounded-2xl bg-[var(--c-primary)] text-white text-[15px] font-semibold disabled:opacity-40">{tr('confirmButton')}</button>
        </div>
        <button onClick={onDelete}
          className="w-full py-3 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteButton')}</button>
      </div>
    </div>
  );
}

// ── ReorderLaterPopup ─────────────────────────────────────────────────────────
// 「あとでやる」一覧を並び替え専用のポップアップ。一覧内で直接ドラッグする方式は、
// 長押しでの並び替え開始とタップでの編集開始の判定が実機で不安定になりやすかったため撤去し、
// 常時ドラッグ可能な専用ハンドル（≡アイコン）を持つ独立したポップアップに切り出した
// （スクロールとの競合・タップとの判定分岐が一切不要になる）。
function ReorderLaterPopup({tasks,onSave,onClose}:{tasks:Task[];onSave:(orderedIds:string[])=>void;onClose:()=>void;}) {
  const {tr,language} = useI18n();
  const [order,setOrder] = useState<string[]>(tasks.map(t=>t.id));
  const byId = new Map(tasks.map(t=>[t.id,t]));
  const [dragId,setDragId] = useState<string|null>(null);
  const [dragDy,setDragDy] = useState(0);
  const [targetIdx,setTargetIdx] = useState<number|null>(null);
  const draggedIdxRef = useRef(-1);
  const targetIdxRef = useRef(-1);
  const startY = useRef(0);
  const slots = useRef<{top:number;height:number}[]>([]);
  const rowRefs = useRef<Record<string,HTMLDivElement|null>>({});
  const rafRef = useRef<number|null>(null);
  const pendingDy = useRef(0);

  // ドラッグ中はDOM順（order）自体を毎フレーム並び替えない——毎回のsplice+key変更で
  // ブラウザがレイアウト全体を再計算し、かくついた動きの原因になっていた。代わりに、
  // ドラッグ開始時に一度だけ計測した位置（slots）と現在のドラッグ先インデックス（targetIdx）
  // から各行の見た目上のtranslateYを計算し、transformだけで動かす（コンポジタ合成のみで
  // 済むため軽い）。実際にorder配列（DOM順）を並び替えるのはドロップ時（onEnd）に1回だけ
  const startDrag=(id:string,e:React.TouchEvent)=>{
    e.stopPropagation();
    const touch=e.touches[0];
    startY.current=touch.clientY;
    const idx=order.indexOf(id);
    draggedIdxRef.current=idx;
    targetIdxRef.current=idx;
    slots.current=order.map(oid=>{
      const r=rowRefs.current[oid]?.getBoundingClientRect();
      return {top:r?.top??0, height:r?.height??60};
    });
    setTargetIdx(idx);
    setDragId(id);
  };

  useEffect(()=>{
    if(!dragId) return;
    // touchmoveのたびに直接setStateせず、次フレームまでまとめてrequestAnimationFrameで
    // 1回だけ反映する（高頻度なtouchmoveをそのままReactの再レンダーに繋げると重くなる）
    const applyMove=()=>{
      rafRef.current=null;
      const dy=pendingDy.current;
      setDragDy(dy);
      const s=slots.current;
      const D=draggedIdxRef.current;
      if(D===-1||!s[D]) return;
      const draggedCenter=s[D].top+s[D].height/2+dy;
      let newTarget=D;
      for(let i=0;i<s.length;i++){
        if(draggedCenter>=s[i].top&&draggedCenter<=s[i].top+s[i].height){newTarget=i;break;}
      }
      if(newTarget!==targetIdxRef.current){
        targetIdxRef.current=newTarget;
        setTargetIdx(newTarget);
      }
    };
    const onMove=(e:TouchEvent)=>{
      e.preventDefault();
      const touch=e.touches[0];
      pendingDy.current=touch.clientY-startY.current;
      if(rafRef.current==null) rafRef.current=requestAnimationFrame(applyMove);
    };
    const onEnd=()=>{
      if(rafRef.current!=null){cancelAnimationFrame(rafRef.current);rafRef.current=null;}
      const D=draggedIdxRef.current, T=targetIdxRef.current;
      if(D!==-1&&T!==-1&&D!==T){
        setOrder(prev=>{
          const next=[...prev];
          const [moved]=next.splice(D,1);
          next.splice(T,0,moved);
          return next;
        });
      }
      setDragId(null);
      setDragDy(0);
      setTargetIdx(null);
      draggedIdxRef.current=-1;
      targetIdxRef.current=-1;
      slots.current=[];
    };
    document.addEventListener('touchmove',onMove,{passive:false});
    document.addEventListener('touchend',onEnd);
    document.addEventListener('touchcancel',onEnd);
    return ()=>{
      if(rafRef.current!=null) cancelAnimationFrame(rafRef.current);
      document.removeEventListener('touchmove',onMove);
      document.removeEventListener('touchend',onEnd);
      document.removeEventListener('touchcancel',onEnd);
    };
  },[dragId]);

  // 元の位置iの行が、ドラッグ中に見た目上どの位置(スロット)に来るかを計算
  // （D:ドラッグ中の行の元位置、T:現在のドラッグ先位置）
  const shiftedIndex=(i:number,D:number,T:number):number=>{
    if(i===D) return T;
    if(D<T) return (i>D&&i<=T) ? i-1 : i;
    return (i>=T&&i<D) ? i+1 : i;
  };

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-black/30 lg:items-center lg:justify-center" onClick={onClose}>
      <div className="flex-1 lg:hidden"/>
      <div className="bg-white w-full max-w-md mx-auto rounded-t-3xl lg:rounded-b-3xl max-h-[80vh] flex flex-col shadow-2xl" onClick={e=>e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 pt-4 pb-3 border-b border-gray-100 shrink-0">
          <h3 className="text-base font-bold text-gray-900">{tr('reorderPopupTitle')}</h3>
          <button onClick={()=>onSave(order)} className="text-sm font-bold text-[var(--c-primary)] px-2 py-1">{tr('taskModalDone')}</button>
        </div>
        <p className="text-xs text-gray-400 px-4 pt-3 pb-1">{tr('reorderPopupHint')}</p>
        <div className="overflow-y-auto px-4 pb-4 pt-2 space-y-2" style={{paddingBottom:'calc(1rem + env(safe-area-inset-bottom))'}}>
          {order.map((id,i)=>{
            const t=byId.get(id);
            if(!t) return null;
            const dragging=dragId===id;
            const Ic=getTaskIcon(t.icon||defaultIconKey(t.name));
            let translateY=0;
            if(dragId){
              if(dragging){
                translateY=dragDy;
              } else if(slots.current[i]){
                const D=draggedIdxRef.current, T=targetIdx??D;
                const newIdx=shiftedIndex(i,D,T);
                translateY=(slots.current[newIdx]?.top??slots.current[i].top)-slots.current[i].top;
              }
            }
            return (
              <div key={id}
                ref={el=>{rowRefs.current[id]=el;}}
                className={`flex items-center gap-2.5 bg-white border rounded-2xl px-3 py-3 select-none ${dragging?'relative z-10 shadow-lg border-[var(--c-primary)] opacity-70':'shadow-sm border-gray-100'}`}
                style={{
                  transform: translateY?`translateY(${translateY}px)`:undefined,
                  transition: dragging?'none':'transform 200ms cubic-bezier(0.2,0,0,1)',
                }}>
                <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{background:t.color||'color-mix(in srgb, var(--c-primary) 15%, white)'}}>
                  <Ic size={14} className={t.color?'text-white':'text-[var(--c-primary)]'}/>
                </div>
                <div className="flex-1 min-w-0">
                  {(t.duration??0)>0&&<p className="text-xs text-gray-400">{durLabel(t.duration??0,language)}</p>}
                  <p className="text-sm font-semibold text-gray-900 truncate">{t.name}</p>
                </div>
                <button onTouchStart={e=>startDrag(id,e)}
                  className="w-9 h-9 -mr-1.5 rounded-lg flex items-center justify-center text-gray-300 active:bg-gray-100 shrink-0" style={{touchAction:'none'}}>
                  <AppIcons.dragHandle size={20}/>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── ReorderTagsPopup ──────────────────────────────────────────────────────────
// タグ一覧の並び替え専用ポップアップ。ReorderLaterPopupと同じ「一覧内で直接ドラッグ
// せず、常時ドラッグ可能な専用ハンドルを持つ独立ポップアップに切り出す」設計を踏襲する
// （スクロールとの競合・タップ編集との判定分岐が実機で不安定になりやすいという既存の教訓）。
// globalTagsはidを持たないが、タグ名は重複登録できない制約（addTag/commitEdit）が
// 既にあるため、name をキーとして安全に使える
function ReorderTagsPopup({tags,onSave,onClose}:{tags:TagDef[];onSave:(ordered:TagDef[])=>void;onClose:()=>void;}) {
  const {tr} = useI18n();
  const [order,setOrder] = useState<string[]>(tags.map(t=>t.name));
  const byName = new Map(tags.map(t=>[t.name,t]));
  const [dragId,setDragId] = useState<string|null>(null);
  const [dragDy,setDragDy] = useState(0);
  const [targetIdx,setTargetIdx] = useState<number|null>(null);
  const draggedIdxRef = useRef(-1);
  const targetIdxRef = useRef(-1);
  const startY = useRef(0);
  const slots = useRef<{top:number;height:number}[]>([]);
  const rowRefs = useRef<Record<string,HTMLDivElement|null>>({});
  const rafRef = useRef<number|null>(null);
  const pendingDy = useRef(0);

  const startDrag=(id:string,e:React.TouchEvent)=>{
    e.stopPropagation();
    const touch=e.touches[0];
    startY.current=touch.clientY;
    const idx=order.indexOf(id);
    draggedIdxRef.current=idx;
    targetIdxRef.current=idx;
    slots.current=order.map(oid=>{
      const r=rowRefs.current[oid]?.getBoundingClientRect();
      return {top:r?.top??0, height:r?.height??56};
    });
    setTargetIdx(idx);
    setDragId(id);
  };

  useEffect(()=>{
    if(!dragId) return;
    const applyMove=()=>{
      rafRef.current=null;
      const dy=pendingDy.current;
      setDragDy(dy);
      const s=slots.current;
      const D=draggedIdxRef.current;
      if(D===-1||!s[D]) return;
      const draggedCenter=s[D].top+s[D].height/2+dy;
      let newTarget=D;
      for(let i=0;i<s.length;i++){
        if(draggedCenter>=s[i].top&&draggedCenter<=s[i].top+s[i].height){newTarget=i;break;}
      }
      if(newTarget!==targetIdxRef.current){
        targetIdxRef.current=newTarget;
        setTargetIdx(newTarget);
      }
    };
    const onMove=(e:TouchEvent)=>{
      e.preventDefault();
      const touch=e.touches[0];
      pendingDy.current=touch.clientY-startY.current;
      if(rafRef.current==null) rafRef.current=requestAnimationFrame(applyMove);
    };
    const onEnd=()=>{
      if(rafRef.current!=null){cancelAnimationFrame(rafRef.current);rafRef.current=null;}
      const D=draggedIdxRef.current, T=targetIdxRef.current;
      if(D!==-1&&T!==-1&&D!==T){
        setOrder(prev=>{
          const next=[...prev];
          const [moved]=next.splice(D,1);
          next.splice(T,0,moved);
          return next;
        });
      }
      setDragId(null);
      setDragDy(0);
      setTargetIdx(null);
      draggedIdxRef.current=-1;
      targetIdxRef.current=-1;
      slots.current=[];
    };
    document.addEventListener('touchmove',onMove,{passive:false});
    document.addEventListener('touchend',onEnd);
    document.addEventListener('touchcancel',onEnd);
    return ()=>{
      if(rafRef.current!=null) cancelAnimationFrame(rafRef.current);
      document.removeEventListener('touchmove',onMove);
      document.removeEventListener('touchend',onEnd);
      document.removeEventListener('touchcancel',onEnd);
    };
  },[dragId]);

  const shiftedIndex=(i:number,D:number,T:number):number=>{
    if(i===D) return T;
    if(D<T) return (i>D&&i<=T) ? i-1 : i;
    return (i>=T&&i<D) ? i+1 : i;
  };

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-black/30 lg:items-center lg:justify-center" onClick={onClose}>
      <div className="flex-1 lg:hidden"/>
      <div className="bg-white w-full max-w-md mx-auto rounded-t-3xl lg:rounded-b-3xl max-h-[80vh] flex flex-col shadow-2xl" onClick={e=>e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 pt-4 pb-3 border-b border-gray-100 shrink-0">
          <h3 className="text-base font-bold text-gray-900">{tr('reorderPopupTitle')}</h3>
          <button onClick={()=>onSave(order.map(n=>byName.get(n)!).filter(Boolean))} className="text-sm font-bold text-[var(--c-primary)] px-2 py-1">{tr('taskModalDone')}</button>
        </div>
        <p className="text-xs text-gray-400 px-4 pt-3 pb-1">{tr('reorderPopupHint')}</p>
        <div className="overflow-y-auto px-4 pb-4 pt-2 space-y-2" style={{paddingBottom:'calc(1rem + env(safe-area-inset-bottom))'}}>
          {order.map((name,i)=>{
            const t=byName.get(name);
            if(!t) return null;
            const dragging=dragId===name;
            let translateY=0;
            if(dragId){
              if(dragging){
                translateY=dragDy;
              } else if(slots.current[i]){
                const D=draggedIdxRef.current, T=targetIdx??D;
                const newIdx=shiftedIndex(i,D,T);
                translateY=(slots.current[newIdx]?.top??slots.current[i].top)-slots.current[i].top;
              }
            }
            return (
              <div key={name}
                ref={el=>{rowRefs.current[name]=el;}}
                className={`flex items-center gap-2.5 bg-white border rounded-2xl px-3 py-3 select-none ${dragging?'relative z-10 shadow-lg border-[var(--c-primary)] opacity-70':'shadow-sm border-gray-100'}`}
                style={{
                  transform: translateY?`translateY(${translateY}px)`:undefined,
                  transition: dragging?'none':'transform 200ms cubic-bezier(0.2,0,0,1)',
                }}>
                <span style={{backgroundColor:t.color}} className="w-4 h-4 rounded-full shrink-0"/>
                <p className="flex-1 text-sm font-semibold text-gray-900 truncate">{t.name}</p>
                <button onTouchStart={e=>startDrag(name,e)}
                  className="w-9 h-9 -mr-1.5 rounded-lg flex items-center justify-center text-gray-300 active:bg-gray-100 shrink-0" style={{touchAction:'none'}}>
                  <AppIcons.dragHandle size={20}/>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Settings Screen ──────────────────────────────────────────────────────────

function ProGateSheet({onClose,onView,feature}:{onClose:()=>void;onView?:()=>void;feature?:string}) {
  const {tr} = useI18n();
  useEffect(()=>{ logAnalyticsEvent('paywall_viewed'); },[]);
  return (
    <div className="fixed inset-0 z-[200] bg-black/40 flex items-end justify-center lg:items-center" onClick={onClose}>
      <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
        <div className="flex justify-center mb-4"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
        <div className="flex flex-col items-center gap-3 mb-6">
          <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{background:'var(--c-primary)'}}>
            <AppIcons.star size={28} className="text-white"/>
          </div>
          <p className="text-[17px] font-bold text-gray-900">{tr('proSheetTitle')}</p>
          <p className="text-sm text-gray-500 text-center leading-relaxed">{feature?tr('proSheetBodyFeature').replace('{feature}',()=>feature):tr('proSheetBodyGeneric')}<br/>{tr('proSheetNote')}</p>
        </div>
        {onView&&<button onClick={onView} className="w-full py-3.5 rounded-2xl text-[15px] font-semibold text-white mb-2" style={{background:'var(--c-primary)'}}>{tr('proSheetViewButton')}</button>}
        <button onClick={onClose} className="w-full py-2.5 text-sm text-gray-400">{tr('proSheetClose')}</button>
      </div>
    </div>
  );
}

function SettingsRow({icon,iconBg,title,desc,onClick,isLast=false,pro=false,isPremium=false}:{
  icon:React.ReactNode; iconBg:string; title:string; desc?:string; onClick?:()=>void; isLast?:boolean; pro?:boolean; isPremium?:boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-gray-50 transition-colors${!isLast?' border-b border-gray-100':''}`}
    >
      <div className="w-[30px] h-[30px] rounded-[8px] flex items-center justify-center shrink-0"
        style={{background:'color-mix(in srgb, var(--c-primary) 15%, white)', color:'var(--c-primary)'}}>
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[15px] font-medium text-gray-900 leading-tight flex items-center gap-1.5">{title}{pro&&!isPremium&&<span className="inline-flex items-center gap-0.5 border border-gray-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-gray-400 leading-none tracking-wide">★ PRO</span>}</p>
        {desc&&<p className="text-xs text-gray-400 mt-0.5">{desc}</p>}
      </div>
      <AppIcons.caretRight className="text-gray-300 shrink-0"/>
    </button>
  );
}

function SettingsScreen({settings,onSettings,onClose,globalTags,onGlobalTags,customTabs,onCustomTabs,onDeleteTabTasks,onDeleteTag,onRenameTag,shopNotifSettings,onShopNotifSettings,shopLocations,onShopLocations,forgetAlerts,onForgetAlerts,cloudUser,migrationStatus,isPremium,onGoogleSignIn,onAppleSignIn,onSignOut,onDeleteAccount,onBulkAdd,bulkHistory,onBulkHistoryDelete,onBulkHistoryEdit,lifePatterns,onLifePatterns,patternOverrides,onApplyPattern,initialSub,tasks,onEditTask,isDesktop=false,onRequestLocationPermission,announcements,hasUnreadAnnouncements,onViewAnnouncements}:{
  onRequestLocationPermission?:(source:string)=>Promise<boolean>;
  settings:Settings; onSettings:(s:Settings)=>void; onClose:()=>void;
  globalTags:TagDef[]; onGlobalTags:(tags:TagDef[])=>void;
  customTabs:CustomTab[]; onCustomTabs:(tabs:CustomTab[])=>void; onDeleteTabTasks:(tabId:string)=>void;
  onDeleteTag:(tagName:string)=>void; onRenameTag:(oldName:string, newName:string, newColor:string)=>void;
  shopNotifSettings:ShopNotifSetting[]; onShopNotifSettings:(s:ShopNotifSetting[])=>void;
  shopLocations:ShopLocation[]; onShopLocations:(l:ShopLocation[])=>void;
  forgetAlerts:ForgetAlert[]; onForgetAlerts:(a:ForgetAlert[])=>void;
  cloudUser:CloudUser|null; migrationStatus:'idle'|'syncing'|'done'|'error'; isPremium:boolean;
  onGoogleSignIn:()=>Promise<void>; onAppleSignIn:()=>Promise<void>; onSignOut:()=>void;
  onDeleteAccount:()=>Promise<boolean>;
  onBulkAdd:(tasks:Omit<Task,'id'>[],endTime:string)=>void;
  bulkHistory:BulkHistoryEntry[];
  onBulkHistoryDelete:(entryId:string)=>void;
  onBulkHistoryEdit:(entryId:string,name:string,startTime:string,endTime:string,icon:string,color:string)=>void;
  lifePatterns:LifePattern[]; onLifePatterns:(p:LifePattern[])=>void;
  patternOverrides:Record<string,string>; onApplyPattern:(dates:string[],patternId:string|null)=>void;
  initialSub?:string;
  tasks:Task[]; onEditTask:(t:Task)=>void;
  isDesktop?:boolean;
  announcements:CloudAnnouncement[]; hasUnreadAnnouncements:boolean; onViewAnnouncements:()=>void;
}) {
  const { tr, language, languagePref, setLanguage } = useI18n();
  const [sub,setSubRaw]        = useState<string|null>(initialSub??null);
  // 戻る操作で常にメイン設定画面まで戻ってしまわないよう、遷移履歴をスタックで保持する。
  // setSub(次の画面) で現在地をスタックに積み、back() でスタックから1つ戻す
  const subHistoryRef = useRef<(string|null)[]>([]);
  const setSub = (next:string|null) => {
    subHistoryRef.current.push(sub);
    setSubRaw(next);
  };
  // PC版の設定画面（独立ページ・左カテゴリナビ＋右コンテンツの2カラム）でのみ使う、選択中カテゴリ
  const [activeSettingsCat,setActiveSettingsCat] = useState<'basic'|'notifications'|'general'|'integration'|'subscription'|'info'>('basic');
  useEffect(()=>{ if(sub==='premium') logAnalyticsEvent('paywall_viewed'); },[sub]);
  useEffect(()=>{ if(sub==='announcements') onViewAnnouncements(); },[sub,onViewAnnouncements]);
  const [appVersion,setAppVersion] = useState<string|null>(null);
  useEffect(()=>{ getAppVersion().then(setAppVersion); },[]);
  // 開発者モード（アプリバージョン行を7回タップで解放。一般ユーザーには表示しない）
  const [devModeUnlocked,setDevModeUnlocked] = useState(false);
  useEffect(()=>{ setDevModeUnlocked(isDevModeUnlocked()); },[]);
  // アカウント削除（設定→アカウント画面）。確認ポップアップ→処理中→成功/失敗、の3状態
  const [deleteAccountConfirm,setDeleteAccountConfirm] = useState(false);
  const [deletingAccount,setDeletingAccount] = useState(false);
  const [deleteAccountError,setDeleteAccountError] = useState(false);
  const runDeleteAccount = async () => {
    setDeletingAccount(true);
    setDeleteAccountError(false);
    const ok = await onDeleteAccount();
    setDeletingAccount(false);
    if(ok){ setDeleteAccountConfirm(false); }
    else { setDeleteAccountError(true); }
  };
  const versionTapCountRef = useRef(0);
  const versionTapTimerRef = useRef<ReturnType<typeof setTimeout>|null>(null);
  const handleVersionTap = () => {
    if(versionTapTimerRef.current) clearTimeout(versionTapTimerRef.current);
    versionTapCountRef.current += 1;
    if(versionTapCountRef.current>=7){
      versionTapCountRef.current = 0;
      localStorage.setItem(DEV_MODE_UNLOCKED_KEY,'1');
      setDevModeUnlocked(true);
      if(navigator.vibrate) navigator.vibrate(50);
      return;
    }
    versionTapTimerRef.current = setTimeout(()=>{ versionTapCountRef.current = 0; },1500);
  };
  // 開発者モードの各種上書き状態。RevenueCat・OS権限は変更せず、UI上の判定結果だけを差し替える
  const [devPlan,setDevPlanState] = useState<'free'|'premium'|null>(null);
  const [firstLaunchDone,setFirstLaunchDone] = useState(true);
  const [tourDone,setTourDone] = useState(true);
  const [notifGranted,setNotifGrantedState] = useState(true);
  const [locGranted,setLocGrantedState] = useState(true);
  const [announcementsSeen,setAnnouncementsSeenState] = useState(true);
  const [selectedAnnouncementId,setSelectedAnnouncementId] = useState<string|null>(null);
  useEffect(()=>{
    setDevPlanState(getDevPremiumOverride());
    setFirstLaunchDone(!!localStorage.getItem(WAKESLEEP_ASKED_KEY));
    setTourDone(!!localStorage.getItem(TOUR_COMPLETED_KEY));
    setNotifGrantedState(!isDevDenied(DEV_NOTIF_DENIED_KEY));
    setLocGrantedState(!isDevDenied(DEV_LOCATION_DENIED_KEY));
    setAnnouncementsSeenState(UPDATE_ANNOUNCEMENT_DEFS.every(a=>getSeenAnnouncementIds().includes(a.id)));
  },[]);
  const setDevPlan=(p:'free'|'premium'|null)=>{ setDevPlanState(p); setDevPremiumOverride(p); };
  const toggleFirstLaunch=()=>{
    const next=!firstLaunchDone;
    if(next){
      localStorage.setItem(WAKESLEEP_ASKED_KEY,'1');
      localStorage.setItem(TOUR_COMPLETED_KEY,'1');
      localStorage.setItem(NOTIF_ASKED_KEY,'1');
    }else{
      localStorage.removeItem(WAKESLEEP_ASKED_KEY);
      localStorage.removeItem(TOUR_COMPLETED_KEY);
      localStorage.removeItem(NOTIF_ASKED_KEY);
    }
    window.location.reload();
  };
  const toggleTour=()=>{
    const next=!tourDone;
    if(next) localStorage.setItem(TOUR_COMPLETED_KEY,'1');
    else localStorage.removeItem(TOUR_COMPLETED_KEY);
    window.location.reload();
  };
  const toggleAnnouncementsSeen=()=>{
    const next=!announcementsSeen;
    if(next) localStorage.setItem(ANNOUNCEMENTS_SEEN_KEY,JSON.stringify(UPDATE_ANNOUNCEMENT_DEFS.map(a=>a.id)));
    else localStorage.removeItem(ANNOUNCEMENTS_SEEN_KEY);
    window.location.reload();
  };
  const toggleNotifGranted=()=>{
    const next=!notifGranted;
    setNotifGrantedState(next);
    if(next) localStorage.removeItem(DEV_NOTIF_DENIED_KEY); else localStorage.setItem(DEV_NOTIF_DENIED_KEY,'1');
  };
  const toggleLocGranted=()=>{
    const next=!locGranted;
    setLocGrantedState(next);
    if(next) localStorage.removeItem(DEV_LOCATION_DENIED_KEY); else localStorage.setItem(DEV_LOCATION_DENIED_KEY,'1');
  };
  const [tagInput,setTagInput] = useState('');
  const [newTagColor,setNewTagColor] = useState(TAG_COLORS[0].bg);
  const [showTagReorderPopup,setShowTagReorderPopup] = useState(false);
  const [editIdx,setEditIdx]   = useState<number|null>(null);
  const [editVal,setEditVal]   = useState('');
  const [editColor,setEditColor]   = useState(TAG_COLORS[0].bg);
  const [tabInput,setTabInput]     = useState('');
  const [editTabId,setEditTabId]   = useState<string|null>(null);
  const [editTabVal,setEditTabVal] = useState('');
  const [deleteTabId,setDeleteTabId] = useState<string|null>(null);
  const [deleteTabMode,setDeleteTabMode] = useState<'move'|'delete'|null>(null);
  const _today0 = todayStr();
  const _todayD = new Date(_today0+'T12:00:00');
  const [bulkName,setBulkName] = useState('');
  const [bulkStart,setBulkStart] = useState('09:00');
  const [bulkEnd,setBulkEnd] = useState('17:00');
  const [bulkDates,setBulkDates] = useState<Set<string>>(new Set());
  const [bulkVm,setBulkVm] = useState({year:_todayD.getFullYear(),month:_todayD.getMonth()});
  const [bulkDone,setBulkDone] = useState(false);
  const [bulkIconOverride,setBulkIconOverride] = useState<string|null>(null);
  const [bulkIconSheet,setBulkIconSheet] = useState(false);
  const [bulkColor,setBulkColor] = useState('');
  const [histExp,setHistExp]       = useState<string|null>(null);
  const [histEditName,setHEN]      = useState('');
  const [histEditStart,setHES]     = useState('');
  const [histEditEnd,setHEE]       = useState('');
  const [histEditIcon,setHEIcon]   = useState('task');
  const [histEditColor,setHEColor] = useState('');
  const [histIconSheet,setHIconSh] = useState(false);
  const [bulkEditId,setBulkEditId] = useState<string|null>(null);
  const [bulkDeleteId,setBulkDeleteId] = useState<string|null>(null);
  const _lpToday = todayStr();
  const _lpTodayD= new Date(_lpToday+'T12:00:00');
  const [lpVm,setLpVm]             = useState({year:_lpTodayD.getFullYear(),month:_lpTodayD.getMonth()});
  const [lpSelectedDates,setLpSel] = useState<Set<string>>(new Set());
  const [lpActivePat,setLpActivePat] = useState<string|null>(null);
  const [lpAddMode,setLpAddMode]   = useState(false);
  const [lpNewName,setLpNewName]   = useState('');
  const [lpNewWake,setLpNewWake]   = useState('07:00');
  const [lpNewSleep,setLpNewSleep] = useState('23:00');
  const [lpNewColor,setLpNewColor] = useState('#94CFC8');
  const [lpEditId,setLpEditId]     = useState<string|null>(null);
  const [lpDeleteId,setLpDeleteId] = useState<string|null>(null);
  const [lpEditName,setLpEditName] = useState('');
  const [lpEditWake,setLpEditWake] = useState('');
  const [lpEditSleep,setLpEditSleep] = useState('');
  const [lpEditColor,setLpEditColor] = useState('');
  const [lpEditConfirmId,setLpEditConfirmId] = useState<string|null>(null);
  const [colorPicking,setColorPicking] = useState<'wake'|'sleep'|null>(null);
  const { purchase, restore, isPurchasing, priceString, trialEligible } = usePremium();
  const [proPrompt,setProPrompt] = useState<string|null>(null);
  const proSheet = proPrompt ? <ProGateSheet feature={proPrompt} onClose={()=>setProPrompt(null)} onView={()=>{setProPrompt(null);setSub('premium');}}/> : null;

  const back = () => setSubRaw(subHistoryRef.current.pop() ?? null);

  const subHeader = (title:string) => isDesktop ? (
    <div className="bg-white border-b border-gray-200 px-8 py-4 flex items-center shrink-0">
      <button onClick={back} className="flex items-center gap-1 shrink-0" style={{color:'var(--c-primary)'}}>
        <AppIcons.caretLeft size={20}/>
        <span className="text-[15px] font-medium whitespace-nowrap">{tr('settingsTitle')}</span>
      </button>
      <h2 className="flex-1 text-center text-[19px] font-bold text-gray-900 truncate px-1">{title}</h2>
      <div className="shrink-0" style={{width:'70px'}}/>
    </div>
  ) : (
    <div className="bg-white border-b border-gray-200 px-4 py-3.5 flex items-center shrink-0" style={{paddingTop:'calc(0.875rem + env(safe-area-inset-top))'}}>

      <button onClick={back} className="flex items-center gap-0.5 shrink-0 min-w-[44px]" style={{color:'var(--c-primary)'}}>
        <AppIcons.caretLeft size={20}/>
        {(language==='ja'||language==='ko'||language==='zh-TW')&&<span className="text-[15px] whitespace-nowrap">{tr('settingsTitle')}</span>}
      </button>
      <h2 className="flex-1 text-center text-[17px] font-semibold text-gray-900 truncate px-1">{title}</h2>
      <div className="shrink-0 min-w-[44px]"/>
    </div>
  );

  const comingSoon = (icon:React.ReactNode, msg:string) => (
    <div className="flex flex-col items-center justify-center pt-20 gap-3">
      <div className="text-gray-300">{icon}</div>
      <p className="text-[17px] font-semibold text-gray-900">{tr('comingSoonLabel')}</p>
      <p className="text-sm text-gray-400 text-center px-8 leading-relaxed">{msg}</p>
    </div>
  );

  const addTag = () => {
    const t = tagInput.trim();
    if(!t || globalTags.some(td=>td.name===t)) return;
    if(!isPremium && globalTags.length >= 2) { setProPrompt(tr('proFeatureTags')); return; }
    onGlobalTags([...globalTags, {name:t, color:newTagColor}]);
    setTagInput('');
  };
  const [deleteTagIdx,setDeleteTagIdx] = useState<number|null>(null);
  const [pendingCommitEdit,setPendingCommitEdit] = useState(false);
  const deleteTag = (i:number) => setDeleteTagIdx(i);
  const startEdit = (i:number) => { setEditIdx(i); setEditVal(globalTags[i].name); setEditColor(globalTags[i].color); };
  const commitEdit = () => {
    if(editIdx===null) return;
    const v = editVal.trim();
    if(!v || globalTags.some((t,i)=>t.name===v&&i!==editIdx&&t.color===editColor)) { setEditIdx(null); return; }
    const orig=globalTags[editIdx];
    if(orig.name===v && orig.color===editColor){ setEditIdx(null); return; }
    setPendingCommitEdit(true);
  };
  const doCommitEdit = () => {
    if(editIdx===null) return;
    const v=editVal.trim(); if(!v) return;
    const oldName=globalTags[editIdx].name;
    onRenameTag(oldName, v, editColor);
    setEditIdx(null); setPendingCommitEdit(false);
  };

  if(sub==='bulkInput'){
    const bDays=(()=>{
      const {year,month}=bulkVm;
      const first=new Date(year,month,1).getDay();
      const total=new Date(year,month+1,0).getDate();
      const arr:(string|null)[]=Array(first).fill(null);
      for(let d=1;d<=total;d++) arr.push(dateToStr(new Date(year,month,d)));
      return arr;
    })();
    const t2m=(t:string)=>{const [h,m]=t.split(':').map(Number);return h*60+m;};
    const bDur=Math.max(0,t2m(bulkEnd)-t2m(bulkStart));
    const toggleDate=(d:string)=>setBulkDates(prev=>{const s=new Set(prev);if(s.has(d))s.delete(d);else s.add(d);return s;});
    const bulkIcon = bulkIconOverride ?? defaultIconKey(bulkName);
    const register=()=>{
      if(!bulkName.trim()||bulkDates.size===0) return;
      const thisMonth=todayStr().slice(0,7);
      if(!isPremium&&bulkHistory.filter(e=>e.registeredAt.startsWith(thisMonth)).length>=1){setProPrompt(tr('proFeatureBulkInput'));return;}
      onBulkAdd([...bulkDates].map(date=>({
        name:bulkName.trim(),startTime:bulkStart,duration:bDur,
        date,completed:false,isLater:false,memo:'',
        icon:bulkIconOverride ?? defaultIconKey(bulkName.trim()),
        color:bulkColor,
      } as Omit<Task,'id'>)), bulkEnd);
      setBulkName('');setBulkDates(new Set());setBulkDone(true);setBulkIconOverride(null);setBulkColor('');
      setTimeout(()=>setBulkDone(false),2000);
    };
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('bulkInputTitle'))}{proSheet}
        <div className="flex-1 overflow-y-auto px-4 pb-10">
          {!isPremium&&<p className="text-xs text-gray-400 px-1 mt-4 mb-4">{tr('bulkInputFreeLimitNote')}</p>}
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-4">{tr('bulkInputTaskInfoLabel')}</p>
          <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-gray-100">
              <button onClick={()=>setBulkIconSheet(true)}
                className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 active:opacity-80"
                style={{background:bulkColor||'var(--c-primary)'}}>
                {(()=>{const Ic=getTaskIcon(bulkIcon);return <Ic size={22} className="text-white"/>;})()}
              </button>
              <input value={bulkName} onChange={e=>setBulkName(e.target.value)}
                placeholder={tr('bulkInputNamePlaceholder')}
                className="flex-1 text-base font-medium text-gray-800 bg-transparent outline-none placeholder-gray-300"/>
            </div>
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-gray-100">
              <AppIcons.clock size={18} className="text-gray-400 shrink-0"/>
              <span className="text-sm font-medium text-gray-500 shrink-0 whitespace-nowrap">{tr('fieldStartTime')}</span>
              <input type="time" value={bulkStart} onChange={e=>setBulkStart(e.target.value)}
                className="flex-1 text-sm text-gray-800 bg-transparent outline-none"/>
            </div>
            <div className="flex items-center gap-3 px-4 py-3.5">
              <AppIcons.clock size={18} className="text-gray-400 shrink-0"/>
              <span className="text-sm font-medium text-gray-500 shrink-0 whitespace-nowrap">{tr('fieldEndTime')}</span>
              <input type="time" value={bulkEnd} onChange={e=>setBulkEnd(e.target.value)}
                className="flex-1 text-sm text-gray-800 bg-transparent outline-none"/>
            </div>
          </div>
          <div className="flex items-center justify-between px-1 mb-2 mt-6">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">{tr('bulkInputSelectDateLabel')}</p>
            {bulkDates.size>0&&<span className="text-xs text-[var(--c-primary)] font-semibold">{tr('bulkInputDaysSelected').replace('{n}',()=>String(bulkDates.size))}</span>}
          </div>
          <div className="bg-white rounded-2xl overflow-hidden shadow-sm px-3 py-3">
            <div className="flex items-center justify-between mb-3">
              <button onClick={()=>setBulkVm(m=>shiftMonth(m.year,m.month,-1))} className="w-9 h-9 flex items-center justify-center text-gray-600"><AppIcons.caretLeft/></button>
              <span className="font-bold text-gray-900 text-base">{language==='ja'?`${bulkVm.year}年${bulkVm.month+1}月`:language==='ko'?`${bulkVm.year}년 ${bulkVm.month+1}월`:language==='zh-TW'?`${bulkVm.year}年${bulkVm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[bulkVm.month]} de ${bulkVm.year}`:language==='pt'?`${MONTH_NAMES_PT[bulkVm.month]} de ${bulkVm.year}`:language==='vi'?`Tháng ${bulkVm.month+1}, ${bulkVm.year}`:language==='th'?`${MONTH_NAMES_TH[bulkVm.month]} ${bulkVm.year}`:language==='id'?`${MONTH_NAMES_ID[bulkVm.month]} ${bulkVm.year}`:`${MONTH_NAMES_EN[bulkVm.month]} ${bulkVm.year}`}</span>
              <button onClick={()=>setBulkVm(m=>shiftMonth(m.year,m.month,1))} className="w-9 h-9 flex items-center justify-center text-gray-600"><AppIcons.caretRight/></button>
            </div>
            <div className="grid grid-cols-7 mb-1">
              {DAY_NAMES.map((n,i)=>(
                <div key={i} className={`text-center text-xs font-semibold py-1 text-gray-400`}>{dayNameFor(language,i)}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-y-1">
              {bDays.map((d,i)=>{
                const isSel=d?bulkDates.has(d):false;
                const isToday=d===_today0;
                return (
                  <button key={i} disabled={!d} onClick={()=>d&&toggleDate(d)}
                    className="flex items-center justify-center h-9 rounded-xl active:bg-gray-50">
                    <span className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                      !d?'':isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-100 font-bold text-gray-900':'text-gray-600'
                    }`}>
                      {d?new Date(d+'T12:00:00').getDate():''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex justify-center gap-3 mt-6">
            <button onClick={()=>setSub('bulkHistory')}
              className="flex-1 py-4 rounded-2xl text-sm font-semibold bg-white text-gray-600 shadow-sm">
              {tr('bulkInputViewHistoryButton')}
            </button>
            <button onClick={register}
              disabled={!bulkName.trim()||bulkDates.size===0}
              className={`flex-1 py-4 rounded-2xl text-sm font-bold transition-colors ${!bulkName.trim()||bulkDates.size===0?'bg-gray-100 text-gray-400':'bg-[var(--c-primary)] text-white'}`}>
              {bulkDone?tr('bulkInputRegisteredDone'):tr('bulkInputRegisterButton')}
            </button>
          </div>
        </div>
        {bulkIconSheet&&(
          <div className="fixed inset-0 z-[90] bg-black/40 flex flex-col justify-end lg:justify-center" onClick={()=>setBulkIconSheet(false)}>
            <div className="bg-white rounded-t-3xl lg:rounded-b-3xl max-h-[78vh] flex flex-col w-full max-w-md mx-auto" onClick={e=>e.stopPropagation()}>
              <div className="flex justify-center pt-3 shrink-0"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
              <div className="flex items-center justify-between px-5 pt-3 pb-2 shrink-0">
                <span className="text-base font-bold text-gray-900">{tr('iconColorSheetTitle')}</span>
                <button onClick={()=>setBulkIconSheet(false)} className="px-4 py-1.5 bg-gray-700 text-white text-sm font-semibold rounded-full">{tr('taskModalDone')}</button>
              </div>
              <div className="overflow-y-auto px-5 pb-10 flex-1">
                <p className="text-xs font-bold text-gray-400 mb-2 mt-1">{tr('colorSectionLabel')}</p>
                <div className="flex gap-2 mb-5" style={{overflowX:'auto',WebkitOverflowScrolling:'touch',paddingTop:'4px',paddingBottom:'4px',paddingLeft:'4px'}}>
                  {TASK_COLORS.map((c,i)=>(
                    <button key={i} onClick={()=>setBulkColor(c)}
                      className={`shrink-0 w-8 h-8 rounded-full border-2 transition-all ${bulkColor===c?'border-gray-800 scale-110':'border-gray-100'}`}
                      style={{background:c||'#E5E7EB'}}/>
                  ))}
                </div>
                {ICON_CATEGORIES.map(cat=>(
                  <div key={cat.label} className="mb-5">
                    <p className="text-xs font-bold text-gray-400 mb-2">{language==='ja'?cat.label:language==='ko'?cat.labelKo:language==='zh-TW'?cat.labelZhTw:language==='es'?cat.labelEs:language==='pt'?cat.labelPt:language==='vi'?cat.labelVi:language==='th'?cat.labelTh:language==='id'?cat.labelId:cat.labelEn}</p>
                    <div className="grid grid-cols-5 gap-2">
                      {cat.icons.map(opt=>{
                        const Ic=getTaskIcon(opt.key);
                        const sel=bulkIcon===opt.key;
                        const bg=bulkColor||'var(--c-primary)';
                        const locked=!!opt.pro&&!isPremium;
                        return (
                          <button key={opt.key} onClick={()=>{if(locked){setProPrompt(tr('proFeatureIconUse').replace('{name}',()=>language==='ja'?opt.label:language==='ko'?opt.labelKo:language==='zh-TW'?opt.labelZhTw:language==='es'?opt.labelEs:language==='pt'?opt.labelPt:language==='vi'?opt.labelVi:language==='th'?opt.labelTh:language==='id'?opt.labelId:opt.labelEn));return;}setBulkIconOverride(opt.key);}}
                            className={`relative flex flex-col items-center gap-1.5 py-3 rounded-2xl ${sel?'':'bg-gray-50'}`}
                            style={sel?{background:bg}:undefined}>
                            <Ic size={22} className={sel?'text-white':locked?'text-gray-300':'text-gray-700'}/>
                            {locked&&<AppIcons.lock size={10} className="absolute top-1.5 right-1.5 text-gray-300"/>}
                            </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if(sub==='bulkHistory'){
    const disp=bulkHistory.slice(0,10);
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('bulkHistoryTitle'))}{proSheet}
        <div className="flex-1 overflow-y-auto px-4 pb-10">
          {disp.length===0&&(
            <div className="flex flex-col items-center justify-center pt-20 gap-3">
              <AppIcons.task size={40} className="text-gray-300"/>
              <p className="text-sm text-gray-400">{tr('bulkHistoryEmpty')}</p>
            </div>
          )}
          <div className="mt-6 flex flex-col gap-3">
            {disp.map(entry=>{
              const isExp=histExp===entry.id;
              const dt=new Date(entry.registeredAt);
              const dateLabel=language==='ja'?`${dt.getMonth()+1}/${dt.getDate()}`:language==='ko'?`${dt.getMonth()+1}월 ${dt.getDate()}일`:language==='zh-TW'?`${dt.getMonth()+1}/${dt.getDate()}`:language==='es'?`${dt.getDate()} de ${MONTH_NAMES_ES[dt.getMonth()].slice(0,3)}.`:language==='pt'?`${dt.getDate()} de ${MONTH_NAMES_PT[dt.getMonth()].slice(0,3)}.`:language==='vi'?`${dt.getDate()}/${dt.getMonth()+1}`:language==='th'?`${dt.getDate()} ${MONTH_NAMES_TH[dt.getMonth()].slice(0,3)}`:language==='id'?`${dt.getDate()} ${MONTH_NAMES_ID[dt.getMonth()].slice(0,3)}`:`${MONTH_NAMES_EN[dt.getMonth()].slice(0,3)} ${dt.getDate()}`;
              return (
                <div key={entry.id} className="bg-white rounded-2xl overflow-hidden shadow-sm">
                  <button className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50" onClick={()=>setHistExp(isExp?null:entry.id)}>
                    <div className="flex-1 min-w-0 text-left">
                      <p className="text-sm font-semibold text-gray-800">{entry.name}</p>
                      <p className="text-xs text-gray-400 mt-0.5">{tr('bulkHistoryEntryMeta').replace('{start}',()=>entry.startTime).replace('{end}',()=>entry.endTime).replace('{days}',()=>String(entry.dates.length)).replace('{date}',()=>dateLabel)}</p>
                    </div>
                    <AppIcons.caretDown size={14} className={`text-gray-400 shrink-0 transition-transform ${isExp?'rotate-180':''}`}/>
                  </button>
                  {isExp&&(
                    <div className="border-t border-gray-100 px-4 py-3 flex gap-2">
                      <button onClick={()=>{
                          setHEN(entry.name);setHES(entry.startTime);setHEE(entry.endTime);
                          setHEIcon(entry.icon??defaultIconKey(entry.name));setHEColor(entry.color??'');
                          setBulkEditId(entry.id);
                        }}
                        className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[var(--c-primary)] text-white">{tr('bulkEditButton')}</button>
                      <button onClick={()=>setBulkDeleteId(entry.id)}
                        className="flex-1 py-2.5 rounded-xl text-sm font-semibold bg-[#D97A7A] text-white">{tr('bulkDeleteButton')}</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {bulkEditId&&(()=>{
          const entry=bulkHistory.find(e=>e.id===bulkEditId);
          if(!entry) return null;
          return (
            <div className="fixed inset-0 z-[90] bg-black/40 flex flex-col justify-end lg:justify-center" onClick={()=>setBulkEditId(null)}>
              <div className="bg-white rounded-t-3xl lg:rounded-b-3xl flex flex-col w-full max-w-md mx-auto" onClick={e=>e.stopPropagation()}>
                <div className="flex justify-center pt-3 shrink-0"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
                <div className="flex items-center justify-between px-5 pt-3 pb-2 shrink-0">
                  <button onClick={()=>setBulkEditId(null)} className="text-sm text-gray-400 font-medium">{tr('cancelButton')}</button>
                  <span className="text-base font-bold text-gray-900">{tr('bulkEditButton')}</span>
                  <button onClick={()=>{
                      onBulkHistoryEdit(entry.id,histEditName.trim()||entry.name,histEditStart,histEditEnd,histEditIcon,histEditColor);
                      setBulkEditId(null);setHistExp(null);
                    }}
                    className="text-sm font-semibold text-[var(--c-primary)]">{tr('taskModalSave')}</button>
                </div>
                <div className="px-5 pb-8">
                  <p className="text-xs text-gray-400 mb-4">{tr('bulkEditAllDaysNote').replace('{n}',()=>String(entry.dates.length))}</p>
                  <div className="bg-gray-50 rounded-xl px-3 py-2.5 flex flex-col gap-2.5">
                    <div className="flex items-center gap-2">
                      <button onClick={()=>setHIconSh(true)}
                        className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 active:opacity-80"
                        style={{background:histEditColor||'var(--c-primary)'}}>
                        {(()=>{const Ic=getTaskIcon(histEditIcon);return <Ic size={16} className="text-white"/>;})()}
                      </button>
                      <input value={histEditName} onChange={e=>setHEN(e.target.value)}
                        className="flex-1 text-sm text-gray-800 bg-transparent outline-none border-b border-gray-200 pb-0.5"/>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-500 shrink-0 whitespace-nowrap">{tr('fieldStartTime')}</span>
                      <input type="time" value={histEditStart} onChange={e=>setHES(e.target.value)}
                        className="flex-1 text-sm text-gray-800 bg-transparent outline-none"/>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-500 shrink-0 whitespace-nowrap">{tr('fieldEndTime')}</span>
                      <input type="time" value={histEditEnd} onChange={e=>setHEE(e.target.value)}
                        className="flex-1 text-sm text-gray-800 bg-transparent outline-none"/>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
        {bulkDeleteId&&(()=>{
          const dp=bulkHistory.find(e=>e.id===bulkDeleteId);
          if(!dp) return null;
          return (
            <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setBulkDeleteId(null)}>
              <div className="absolute inset-0 bg-black/40"/>
              <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
                <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteNamedConfirmTitle').replace('{name}',()=>dp.name)}</p>
                <p className="text-center text-[13px] text-gray-400 mb-6">{tr('bulkDeleteAllDaysNote').replace('{n}',()=>String(dp.dates.length))}</p>
                <div className="flex flex-col gap-3">
                  <button onClick={()=>{onBulkHistoryDelete(dp.id);setHistExp(null);setBulkDeleteId(null);}}
                    className="w-full py-3.5 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
                  <button onClick={()=>setBulkDeleteId(null)} className="w-full py-3.5 rounded-2xl bg-gray-50 text-gray-500 text-[15px] font-semibold">{tr('cancelButton')}</button>
                </div>
              </div>
            </div>
          );
        })()}
        {histIconSheet&&(
          <div className="fixed inset-0 z-[95] bg-black/40 flex flex-col justify-end lg:justify-center" onClick={()=>setHIconSh(false)}>
            <div className="bg-white rounded-t-3xl lg:rounded-b-3xl max-h-[78vh] flex flex-col w-full max-w-md mx-auto" onClick={e=>e.stopPropagation()}>
              <div className="flex justify-center pt-3 shrink-0"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
              <div className="flex items-center justify-between px-5 pt-3 pb-2 shrink-0">
                <span className="text-base font-bold text-gray-900">{tr('iconSheetTitleShort')}</span>
                <button onClick={()=>setHIconSh(false)} className="px-4 py-1.5 bg-gray-700 text-white text-sm font-semibold rounded-full">{tr('taskModalDone')}</button>
              </div>
              <div className="overflow-y-auto px-5 pb-10 flex-1">
                <p className="text-xs font-bold text-gray-400 mb-2 mt-1">{tr('colorSectionLabel')}</p>
                <div className="flex gap-2 mb-5 flex-wrap" style={{paddingLeft:'4px',paddingTop:'4px',paddingBottom:'4px'}}>
                  {TASK_COLORS.map((c,i)=>(
                    <button key={i} onClick={()=>setHEColor(c)}
                      className={`w-8 h-8 rounded-full border-2 transition-all ${histEditColor===c?'border-gray-700 scale-110':'border-transparent'}`}
                      style={{background:c||'#E5E7EB'}}/>
                  ))}
                </div>
                {ICON_CATEGORIES.map(cat=>(
                  <div key={cat.label} className="mb-5">
                    <p className="text-xs font-bold text-gray-400 mb-2">{language==='ja'?cat.label:language==='ko'?cat.labelKo:language==='zh-TW'?cat.labelZhTw:language==='es'?cat.labelEs:language==='pt'?cat.labelPt:language==='vi'?cat.labelVi:language==='th'?cat.labelTh:language==='id'?cat.labelId:cat.labelEn}</p>
                    <div className="grid grid-cols-5 gap-2">
                      {cat.icons.map(opt=>{
                        const Ic=getTaskIcon(opt.key);
                        const sel=histEditIcon===opt.key;
                        const bg=histEditColor||'var(--c-primary)';
                        const locked=!!opt.pro&&!isPremium;
                        return (
                          <button key={opt.key} onClick={()=>{if(locked){setProPrompt(tr('proFeatureIconUse').replace('{name}',()=>language==='ja'?opt.label:language==='ko'?opt.labelKo:language==='zh-TW'?opt.labelZhTw:language==='es'?opt.labelEs:language==='pt'?opt.labelPt:language==='vi'?opt.labelVi:language==='th'?opt.labelTh:language==='id'?opt.labelId:opt.labelEn));return;}setHEIcon(opt.key);}}
                            className={`relative flex flex-col items-center gap-1.5 py-3 rounded-2xl ${sel?'':'bg-gray-50'}`}
                            style={sel?{background:bg}:undefined}>
                            <Ic size={22} className={sel?'text-white':locked?'text-gray-300':'text-gray-700'}/>
                            {locked&&<AppIcons.lock size={10} className="absolute top-1.5 right-1.5 text-gray-300"/>}
                            </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if(sub==='stats') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('statsScreenTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">{comingSoon(<AppIcons.stats size={48}/>,tr('statsComingSoonDesc'))}</div>
    </div>
  );

  if(sub==='tabs') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowTabsTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        {!isPremium&&<p className="text-xs text-gray-400 px-1 mt-4 mb-4">{tr('fileTabsFreeLimitNote')}</p>}
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-4">{tr('newTabSectionLabel')}</p>
        <div className="bg-white rounded-2xl shadow-sm px-4 py-3">
          <div className="flex gap-2 items-center">
            <input value={tabInput} onChange={e=>setTabInput(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'){const v=tabInput.trim();if(v){if(!isPremium&&customTabs.length>=1){setProPrompt(tr('proFeatureTabs'));return;}onCustomTabs([...customTabs,{id:uid(),name:v}]);setTabInput('');}}} }
              placeholder={tr('tabNamePlaceholder')}
              className="flex-1 text-[15px] bg-transparent outline-none text-gray-900 placeholder-gray-300 border-b border-gray-200 pb-1"/>
            <button onClick={()=>{const v=tabInput.trim();if(v){if(!isPremium&&customTabs.length>=1){setProPrompt(tr('proFeatureTabs'));return;}onCustomTabs([...customTabs,{id:uid(),name:v}]);setTabInput('');}}}
              className="px-4 py-1.5 bg-[var(--c-primary)] text-white text-sm font-semibold rounded-xl shrink-0">{tr('addButton')}</button>
          </div>
        </div>
        {customTabs.length>0&&(
          <>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('tabListSectionLabel')}</p>
            <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
              {customTabs.map((tab,i)=>(
                <div key={tab.id}>
                  <div className={`px-4 py-3 flex items-center gap-3${i<customTabs.length-1?' border-b border-gray-100':''}`}>
                    {editTabId===tab.id ? (
                      <input autoFocus value={editTabVal} onChange={e=>setEditTabVal(e.target.value)}
                        onKeyDown={e=>{if(e.key==='Enter'){const v=editTabVal.trim();if(v)onCustomTabs(customTabs.map(t=>t.id===tab.id?{...t,name:v}:t));setEditTabId(null);}}}
                        className="flex-1 text-[15px] border-b border-gray-300 outline-none bg-transparent text-gray-900 py-0.5"/>
                    ) : (
                      <div className="flex-1 min-w-0">
                        <span className="text-[15px] text-gray-900">{tab.name}</span>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-[12px] text-gray-400">{tr('showInAllLabel')}</span>
                          <button
                            onClick={()=>onCustomTabs(customTabs.map(t=>t.id===tab.id?{...t,showInAll:t.showInAll===false?undefined:false}:t))}
                            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${tab.showInAll===false?'bg-gray-200':'bg-[var(--c-primary)]'}`}>
                            <span className={`inline-block h-4 w-4 mt-0.5 rounded-full bg-white shadow transition-transform ${tab.showInAll===false?'translate-x-0.5':'translate-x-4'}`}/>
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="flex gap-1 shrink-0">
                      <button onClick={()=>{if(editTabId===tab.id){const v=editTabVal.trim();if(v)onCustomTabs(customTabs.map(t=>t.id===tab.id?{...t,name:v}:t));setEditTabId(null);}else{setEditTabId(tab.id);setEditTabVal(tab.name);}}}
                        className="text-xs text-gray-400 font-medium px-2 py-1">
                        {editTabId===tab.id?tr('confirmButton'):tr('editButton')}
                      </button>
                      {editTabId===tab.id
                        ? <button onClick={()=>setEditTabId(null)} className="text-xs text-gray-400 font-medium px-2 py-1">{tr('cancelButton')}</button>
                        : <button onClick={()=>setDeleteTabId(tab.id)} className="text-xs text-[#D97A7A] font-medium px-2 py-1">{tr('deleteButton')}</button>
                      }
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {deleteTabId&&!deleteTabMode&&(()=>{const dt=customTabs.find(t=>t.id===deleteTabId);return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setDeleteTabId(null)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteNamedConfirmTitle').replace('{name}',()=>dt?.name??'')}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">{tr('deleteTabConfirmBody')}</p>
              <div className="flex flex-col gap-3">
                <button onClick={()=>setDeleteTabMode('move')} className="w-full py-3.5 rounded-2xl bg-gray-100 text-gray-900 text-[15px] font-semibold">{tr('moveTasksToAllButton')}</button>
                <button onClick={()=>setDeleteTabMode('delete')} className="w-full py-3.5 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTasksTooButton')}</button>
                <button onClick={()=>setDeleteTabId(null)} className="w-full py-3.5 rounded-2xl bg-gray-50 text-gray-500 text-[15px] font-semibold">{tr('cancelButton')}</button>
              </div>
            </div>
          </div>
        );})()}
        {deleteTabId&&deleteTabMode&&(()=>{const dt=customTabs.find(t=>t.id===deleteTabId);const isDelete=deleteTabMode==='delete';return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setDeleteTabMode(null)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('confirmDeleteTitle')}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">{isDelete?tr('deleteAllTasksInTabBody').replace('{name}',()=>dt?.name??''):tr('moveTasksToAllBody').replace('{name}',()=>dt?.name??'')}</p>
              <div className="flex flex-col gap-3">
                <button onClick={()=>{if(isDelete)onDeleteTabTasks(deleteTabId!);onCustomTabs(customTabs.filter(t=>t.id!==deleteTabId));setDeleteTabId(null);setDeleteTabMode(null);}}
                  className={`w-full py-3.5 rounded-2xl text-[15px] font-semibold ${isDelete?'bg-[#D97A7A] text-white':'bg-gray-100 text-gray-900'}`}>
                  {isDelete?tr('deletePermanentlyButton'):tr('moveAndDeleteButton')}
                </button>
                <button onClick={()=>setDeleteTabMode(null)} className="w-full py-3.5 rounded-2xl bg-gray-50 text-gray-500 text-[15px] font-semibold">{tr('backButton')}</button>
              </div>
            </div>
          </div>
        );})()}
        {customTabs.length===0&&(
          <p className="text-sm text-gray-400 text-center mt-10">{tr('noTabsYet')}</p>
        )}
      </div>
    </div>
  );

  if(sub==='forgetAlerts') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowForgetAlertTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <ForgetAlertsPanel alerts={forgetAlerts} onChange={onForgetAlerts} isPremium={isPremium} onProPrompt={setProPrompt} onRequestLocationPermission={onRequestLocationPermission}/>
      </div>
    </div>
  );

  if(sub==='tags') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowTagsTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        {!isPremium&&<p className="text-xs text-gray-400 px-1 mt-4">{tr('tagsFreeLimitNote')}</p>}

        {/* New tag */}
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-4">{tr('newTagSectionLabel')}</p>
        <div className="bg-white rounded-2xl shadow-sm px-4 pt-4 pb-3">
          <div className="flex gap-2 mb-3 flex-wrap">
            {TAG_COLORS.map(c=>(
              <button key={c.bg} onClick={()=>setNewTagColor(c.bg)}
                style={{backgroundColor:c.bg}}
                className={`w-7 h-7 rounded-full border border-gray-200 transition-all ${newTagColor===c.bg?'ring-2 ring-[var(--c-primary)] ring-offset-1 scale-110':''}`}/>
            ))}
          </div>
          <div className="flex gap-2 items-center">
            <input value={tagInput} onChange={e=>setTagInput(e.target.value)}
              onKeyDown={e=>e.key==='Enter'&&addTag()}
              placeholder={tr('tagNamePlaceholder')}
              className="flex-1 text-[15px] bg-transparent outline-none text-gray-900 placeholder-gray-300 border-b border-gray-200 pb-1"/>
            <button onClick={addTag}
              className="px-4 py-1.5 bg-[var(--c-primary)] text-white text-sm font-semibold rounded-xl shrink-0">{tr('addButton')}</button>
          </div>
          {tagInput.trim()&&(
            <div className="mt-3">
              <span style={{backgroundColor:newTagColor,color:getTagTextColor(newTagColor)}}
                className="inline-block px-3 py-1 rounded-full text-sm font-medium">
                {tagInput.trim()}
              </span>
            </div>
          )}
        </div>

        {/* Tag list */}
        {globalTags.length>0&&(
          <>
            <div className="flex items-center justify-between px-1 mb-2 mt-6">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">{tr('tagListSectionLabel')}</p>
              {globalTags.length>1&&(
                <button onClick={()=>setShowTagReorderPopup(true)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center bg-gray-100 text-gray-500 active:bg-gray-200">
                  <AppIcons.reorder size={14}/>
                </button>
              )}
            </div>
            <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
              {globalTags.map((tag,i)=>(
                <div key={i} className={`px-4 py-3 flex items-center gap-3${i<globalTags.length-1?' border-b border-gray-100':''}`}>
                  {editIdx===i ? (
                    <div className="flex-1 min-w-0">
                      <div className="flex gap-2 mb-2 flex-wrap">
                        {TAG_COLORS.map(c=>(
                          <button key={c.bg} onClick={()=>setEditColor(c.bg)}
                            style={{backgroundColor:c.bg}}
                            className={`w-6 h-6 rounded-full border border-gray-200 transition-all ${editColor===c.bg?'ring-2 ring-[var(--c-primary)] ring-offset-1 scale-110':''}`}/>
                        ))}
                      </div>
                      <input autoFocus value={editVal}
                        onChange={e=>setEditVal(e.target.value)}
                        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commitEdit();}}}
                        className="w-full text-[15px] border-b border-gray-300 outline-none bg-transparent text-gray-900 py-0.5"/>
                    </div>
                  ) : (
                    <>
                      <span style={{backgroundColor:tag.color}} className="w-4 h-4 rounded-full shrink-0"/>
                      <span className="flex-1 text-[15px] text-gray-900">{tag.name}</span>
                    </>
                  )}
                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={()=>editIdx===i?commitEdit():startEdit(i)}
                      className={`text-xs font-medium px-2.5 py-1 rounded-lg ${editIdx===i?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                      {editIdx===i?tr('confirmButton'):tr('editButton')}
                    </button>
                    {editIdx===i
                      ? <button onClick={()=>setEditIdx(null)} className="text-xs font-medium px-2.5 py-1 rounded-lg bg-gray-100 text-gray-400">{tr('cancelButton')}</button>
                      : <button onClick={()=>deleteTag(i)} className="text-xs font-medium px-2.5 py-1 rounded-lg bg-red-50 text-[#D97A7A]">{tr('deleteButton')}</button>
                    }
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {globalTags.length===0&&(
          <p className="text-sm text-gray-400 text-center mt-10">{tr('noTagsYet')}</p>
        )}
        {deleteTagIdx!==null&&(()=>{const dt=globalTags[deleteTagIdx];return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setDeleteTagIdx(null)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteNamedConfirmTitle').replace('{name}',()=>dt?.name??'')}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">{tr('deleteTagConfirmBody')}</p>
              <div className="flex flex-col gap-3">
                <button onClick={()=>{if(dt)onDeleteTag(dt.name);setDeleteTagIdx(null);}} className="w-full py-3.5 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
                <button onClick={()=>setDeleteTagIdx(null)} className="w-full py-3.5 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
              </div>
            </div>
          </div>
        );})()}
        {pendingCommitEdit&&editIdx!==null&&(()=>{const orig=globalTags[editIdx];return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setPendingCommitEdit(false)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('renameNamedConfirmTitle').replace('{name}',()=>orig.name)}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">{tr('renameTagConfirmBody')}</p>
              <div className="flex flex-col gap-3">
                <button onClick={doCommitEdit} className="w-full py-3.5 rounded-2xl bg-[var(--c-primary)] text-white text-[15px] font-semibold">{tr('changeButton')}</button>
                <button onClick={()=>setPendingCommitEdit(false)} className="w-full py-3.5 rounded-2xl bg-gray-100 text-gray-700 text-[15px] font-semibold">{tr('cancelButton')}</button>
              </div>
            </div>
          </div>
        );})()}
        {showTagReorderPopup&&(
          <ReorderTagsPopup tags={globalTags} onSave={ordered=>{onGlobalTags(ordered);setShowTagReorderPopup(false);}} onClose={()=>setShowTagReorderPopup(false)}/>
        )}
      </div>
    </div>
  );

  if(sub==='recurring') {
    const seen=new Set<string>();
    const recurTasks=tasks.filter(t=>{
      if(!t.recurrence||t.isLater) return false;
      const key=`${t.name}|${t.startTime}|${t.recurrence}`;
      if(seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a,b)=>(a.startTime??'').localeCompare(b.startTime??''));
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('rowRecurringTitle'))}
        <div className="flex-1 overflow-y-auto px-4 pb-8">
          {recurTasks.length===0?(
            <div className="flex flex-col items-center justify-center pt-20 gap-3">
              <div className="text-gray-300"><AppIcons.repeat size={48}/></div>
              <p className="text-[17px] font-semibold text-gray-900">{tr('noRecurringTasks')}</p>
              <p className="text-sm text-gray-400 text-center px-8 leading-relaxed">{tr('noRecurringTasksHint')}</p>
            </div>
          ):(
            <>
              <p className="text-xs text-gray-400 px-1 mt-4 mb-2">{language==='ja'?`${recurTasks.length}件`:language==='ko'?`${recurTasks.length}개`:language==='zh-TW'?`${recurTasks.length}項`:`${recurTasks.length}`}</p>
              <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
                {recurTasks.map((t,i)=>{
                  const Icon=getTaskIcon(t.icon||'task');
                  return (
                    <button key={t.id} onClick={()=>{onEditTask(t);onClose();}}
                      className={`w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-gray-50 ${i<recurTasks.length-1?'border-b border-gray-100':''}`}>
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{background:t.color??'var(--c-primary)'}}>
                        <Icon size={18} className="text-white"/>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[15px] font-medium text-gray-900 truncate">{t.name}</p>
                        <p className="text-xs text-gray-400 mt-0.5">{recLabel(t,language)}{t.startTime?` · ${t.startTime}`:''}</p>
                      </div>
                      <AppIcons.caretRight size={14} className="text-gray-300 shrink-0"/>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if(sub==='announcements') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('announcementsTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        {announcements.length===0?(
          <p className="text-sm text-gray-400 text-center py-10">{tr('announcementsEmptyLabel')}</p>
        ):(
          <div className="space-y-3 mt-4">
            {announcements.map(a=>(
              <button key={a.id} onClick={()=>{setSelectedAnnouncementId(a.id);setSub('announcementDetail');}}
                className="w-full text-left bg-white rounded-2xl shadow-sm px-4 py-4 active:bg-gray-50">
                <p className="text-sm font-bold text-gray-900 mb-1">{pickAnnouncementText(a.title,language)}</p>
                <p className="text-xs text-gray-400">{a.date.slice(0,10)}</p>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  if(sub==='announcementDetail') {
    const a = announcements.find(x=>x.id===selectedAnnouncementId);
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('announcementsTitle'))}
        <div className="flex-1 overflow-y-auto px-4 pb-8">
          {a&&(
            <div className="bg-white rounded-2xl shadow-sm px-4 py-4 mt-4">
              <p className="text-sm font-bold text-gray-900 mb-1">{pickAnnouncementText(a.title,language)}</p>
              <p className="text-xs text-gray-400 mb-3">{a.date.slice(0,10)}</p>
              <p className="text-sm text-gray-600 whitespace-pre-wrap leading-relaxed">{pickAnnouncementText(a.body,language)}</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if(sub==='notifications') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowNotificationsTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          <SettingsRow icon={<AppIcons.bell size={18}/>} iconBg="bg-gray-100" title={tr('notificationSettingsRowTitle')}
            desc={(settings.notificationsEnabled??true)?tr('onLabel'):tr('offLabel')}
            onClick={()=>setSub('notifications-general')} isLast/>
        </div>
      </div>
    </div>
  );

  if(sub==='notifications-later') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowLaterAlertTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-4">{tr('laterAlertSectionLabel')}</p>
        <p className="text-xs text-gray-400 px-1 mb-4 leading-relaxed">{tr('laterAlertDesc')}</p>
        <div className="bg-white rounded-2xl shadow-sm px-4 py-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-medium text-gray-800">{tr('notifyToggleLabel')}</p>
            <button onClick={()=>onSettings({...settings,laterReminderHours:(settings.laterReminderHours??72)!==0?0:72})}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.laterReminderHours??72)!==0?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.laterReminderHours??72)!==0?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          {(settings.laterReminderHours??72)!==0&&(
            <div className="flex gap-2 flex-wrap">
              {(language==='ja'?LATER_REMINDER_OPTS:language==='ko'?LATER_REMINDER_OPTS_KO:language==='zh-TW'?LATER_REMINDER_OPTS_ZH_TW:language==='es'?LATER_REMINDER_OPTS_ES:language==='pt'?LATER_REMINDER_OPTS_PT:language==='vi'?LATER_REMINDER_OPTS_VI:language==='th'?LATER_REMINDER_OPTS_TH:language==='id'?LATER_REMINDER_OPTS_ID:LATER_REMINDER_OPTS_EN).filter(o=>o.v!==0).map(o=>{
                const locked=o.v!==72&&!isPremium;
                return (
                  <button key={o.v} onClick={()=>{if(locked){setProPrompt(tr('proFeatureLaterInterval'));return;}onSettings({...settings,laterReminderHours:o.v});}}
                    className={`px-3 py-1.5 rounded-xl text-sm font-medium transition-colors inline-flex items-center gap-1 ${(settings.laterReminderHours??72)===o.v?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                    {locked&&<AppIcons.lock size={10} className="text-gray-400"/>}
                    {o.l}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('appAlertSectionLabel')}</p>
        <p className="text-xs text-gray-400 px-1 mb-4 leading-relaxed">{tr('appAlertDesc')}</p>
        <div className="bg-white rounded-2xl shadow-sm px-4 py-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-medium text-gray-800">{tr('notifyToggleLabel')}</p>
            <button onClick={()=>onSettings({...settings,appInactivityHours:(settings.appInactivityHours??6)!==0?0:6})}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.appInactivityHours??6)!==0?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.appInactivityHours??6)!==0?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          {(settings.appInactivityHours??6)!==0&&(
            <div className="flex gap-2 flex-wrap">
              {(language==='ja'?APP_INACTIVITY_OPTS:language==='ko'?APP_INACTIVITY_OPTS_KO:language==='zh-TW'?APP_INACTIVITY_OPTS_ZH_TW:language==='es'?APP_INACTIVITY_OPTS_ES:language==='pt'?APP_INACTIVITY_OPTS_PT:language==='vi'?APP_INACTIVITY_OPTS_VI:language==='th'?APP_INACTIVITY_OPTS_TH:language==='id'?APP_INACTIVITY_OPTS_ID:APP_INACTIVITY_OPTS_EN).filter(o=>o.v!==0).map(o=>{
                const locked=o.v!==6&&!isPremium;
                return (
                  <button key={o.v} onClick={()=>{if(locked){setProPrompt(tr('proFeatureInactiveInterval'));return;}onSettings({...settings,appInactivityHours:o.v});}}
                    className={`px-3 py-1.5 rounded-xl text-sm font-medium transition-colors inline-flex items-center gap-1 ${(settings.appInactivityHours??6)===o.v?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                    {locked&&<AppIcons.lock size={10} className="text-gray-400"/>}
                    {o.l}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if(sub==='notifications-general') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('notificationSettingsRowTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          <div className="px-4 py-3.5 flex items-center justify-between">
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-medium text-gray-900">{tr('enableNotificationsTitle')}</p>
              <p className="text-xs text-gray-400 mt-0.5">{tr('enableNotificationsDesc')}</p>
            </div>
            <button onClick={()=>{
                const next=!(settings.notificationsEnabled??true);
                if(next) requestNotifyPermission('settings');
                onSettings({...settings,notificationsEnabled:next});
              }}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.notificationsEnabled??true)?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.notificationsEnabled??true)?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
        </div>
        <p className="text-xs text-gray-400 px-1 mt-2 leading-relaxed">{tr('notificationsPermissionHint')}</p>

        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-4">
          <div className="px-4 py-3.5 flex items-center justify-between">
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-medium text-gray-900">{tr('freeSlotNotifyTitle')}</p>
              <p className="text-xs text-gray-400 mt-0.5">{tr('freeSlotNotifyDesc')}</p>
            </div>
            <button onClick={()=>onSettings({...settings,freeSlotNotifyEnabled:!(settings.freeSlotNotifyEnabled??true)})}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.freeSlotNotifyEnabled??true)?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.freeSlotNotifyEnabled??true)?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          <div className="h-px bg-gray-100 mx-4"/>
          <div className="px-4 py-3.5 flex items-center justify-between">
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-medium text-gray-900">{tr('wakeCheckinNotifyTitle')}</p>
              <p className="text-xs text-gray-400 mt-0.5">{tr('wakeCheckinNotifyDesc')}</p>
            </div>
            <button onClick={()=>onSettings({...settings,wakeCheckinEnabled:!(settings.wakeCheckinEnabled??true)})}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.wakeCheckinEnabled??true)?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.wakeCheckinEnabled??true)?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
        </div>
        {isAndroid()&&(
          <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 mt-4">
            <p className="text-[15px] font-medium text-gray-900 mb-1">{tr('androidBatteryOptTitle')}</p>
            <p className="text-xs text-gray-400 leading-relaxed">{tr('androidBatteryOptDesc')}</p>
          </div>
        )}
      </div>
    </div>
  );

  if(sub==='notifications-shop') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowShopNotifTitle'))}
      <div className="flex-1 overflow-y-auto pb-8">
        <div className="mt-6">
          <ShopNotifPanel settings={shopNotifSettings} onChange={onShopNotifSettings}
            notificationsEnabled={settings.notificationsEnabled??true}
            onEnableNotifications={()=>onSettings({...settings,notificationsEnabled:true})}/>
          <ShopLocationPanel locations={shopLocations} onChange={onShopLocations} isPremium={isPremium} onProPrompt={setProPrompt} onRequestLocationPermission={onRequestLocationPermission}/>
        </div>
      </div>
    </div>
  );

  if(sub==='freeCard') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('freeCardScreenTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          <div className="px-4 py-3.5 flex items-center justify-between border-b border-gray-100">
            <p className="text-[15px] font-medium text-gray-900">{tr('showFreeCardLabel')}</p>
            <button onClick={()=>onSettings({...settings,showFreeCard:!(settings.showFreeCard??true)})}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${(settings.showFreeCard??true)?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${(settings.showFreeCard??true)?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          {(settings.showFreeCard??true)&&(
            <div className="px-4 py-3.5">
              <p className="text-[15px] font-medium text-gray-900 mb-3">{tr('minDisplayTimeLabel')}</p>
              <div className="flex gap-2 flex-wrap">
                {([30,60,90,120,150,180] as const).map(m=>{
                  const label=language==='ja'
                    ?(m<60?`${m}分`:m===60?'1時間':m===90?'1.5時間':m===120?'2時間':m===150?'2.5時間':'3時間')
                    :language==='ko'
                    ?(m<60?`${m}분`:m===60?'1시간':m===90?'1시간 30분':m===120?'2시간':m===150?'2시간 30분':'3시간')
                    :language==='zh-TW'
                    ?(m<60?`${m}分鐘`:m===60?'1小時':m===90?'1.5小時':m===120?'2小時':m===150?'2.5小時':'3小時')
                    :(m<60?`${m}m`:m===60?'1h':m===90?'1.5h':m===120?'2h':m===150?'2.5h':'3h');
                  const active=(settings.freeCardMinMin??120)===m;
                  return (
                    <button key={m} onClick={()=>onSettings({...settings,freeCardMinMin:m})}
                      className={`px-3 py-1.5 rounded-xl text-sm font-medium transition-colors ${active?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if(sub==='display') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('settingsDisplayTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          <SettingsRow icon={<AppIcons.palette/>} iconBg="bg-gray-100"
            title={tr('themeColorRowTitle')}
            desc={(language==='ja'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.name:language==='ko'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameKo:language==='zh-TW'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameZhTw:language==='es'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameEs:language==='pt'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.namePt:language==='vi'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameVi:language==='th'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameTh:language==='id'?THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameId:THEMES.find(t=>t.id===(settings.theme??'mint'))?.nameEn)??'Mint'}
            onClick={()=>setSub('themeColor')}/>
          <div className="h-px bg-gray-100 mx-4"/>
          <SettingsRow icon={<AppIcons.home/>} iconBg="bg-gray-100"
            title={tr('appIconRowTitle')}
            desc={(language==='ja'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.name:language==='ko'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameKo:language==='zh-TW'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameZhTw:language==='es'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameEs:language==='pt'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.namePt:language==='vi'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameVi:language==='th'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameTh:language==='id'?APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameId:APP_ICONS.find(t=>t.id===(settings.appIcon??'mint'))?.nameEn)??'Mint'}
            onClick={()=>setSub('appIcon')}/>
          <div className="h-px bg-gray-100 mx-4"/>
          <SettingsRow icon={<AppIcons.freeTime size={18}/>} iconBg="bg-gray-100"
            title={tr('freeCardScreenTitle')}
            desc={(settings.showFreeCard??true)?tr('freeCardShownDesc').replace('{n}',String(settings.freeCardMinMin??120)):tr('freeCardHiddenDesc')}
            onClick={()=>setSub('freeCard')}/>
          <div className="h-px bg-gray-100 mx-4"/>
          <SettingsRow icon={<AppIcons.calendar size={18}/>} iconBg="bg-gray-100"
            title={tr('weekStartRowTitle')}
            desc={(settings.weekStartsOn??0)===1?tr('weekStartMonday'):tr('weekStartSunday')}
            onClick={()=>setSub('weekStart')}/>
          <div className="h-px bg-gray-100 mx-4"/>
          <SettingsRow icon={<AppIcons.textSize size={18}/>} iconBg="bg-gray-100"
            title={tr('fontSizeRowTitle')}
            desc={{small:tr('fontSizeSmall'),standard:tr('fontSizeStandard'),large:tr('fontSizeLarge'),xlarge:tr('fontSizeXLarge')}[settings.fontSize??'standard']}
            onClick={()=>setSub('fontSize')}/>
          <div className="h-px bg-gray-100 mx-4"/>
          <SettingsRow icon={<AppIcons.book size={18}/>} iconBg="bg-gray-100"
            title={tr('settingsLanguageRowTitle')}
            desc={language==='ja'?'日本語':language==='ko'?'한국어':language==='zh-TW'?'繁體中文':language==='es'?'Español':language==='pt'?'Português':language==='vi'?'Tiếng Việt':language==='th'?'ไทย':language==='id'?'Bahasa Indonesia':'English'}
            onClick={()=>setSub('language')} isLast/>
        </div>
      </div>
    </div>
  );

  if(sub==='language') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('settingsLanguageRowTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          {(['auto','ja','en','ko','zh-TW','es','pt','vi','th','id'] as LanguagePref[]).map((code,i)=>(
            <div key={code}>
              {i>0&&<div className="h-px bg-gray-100 mx-4"/>}
              <button onClick={()=>setLanguage(code)}
                className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50">
                <div className="flex-1 text-left">
                  <p className="text-sm font-medium text-gray-800">{code==='auto'?tr('languageAutoLabel'):code==='ja'?'日本語':code==='ko'?'한국어':code==='zh-TW'?'繁體中文':code==='es'?'Español':code==='pt'?'Português':code==='vi'?'Tiếng Việt':code==='th'?'ไทย':code==='id'?'Bahasa Indonesia':'English'}</p>
                  {code==='auto'&&<p className="text-xs text-gray-400 mt-0.5">{tr('languageAutoDesc')}</p>}
                </div>
                {languagePref===code&&<AppIcons.checkSquare size={18} className="text-[var(--c-primary)] shrink-0"/>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if(sub==='weekStart') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('weekStartRowTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          {([0,1] as const).map((code,i)=>(
            <div key={code}>
              {i>0&&<div className="h-px bg-gray-100 mx-4"/>}
              <button onClick={()=>onSettings({...settings,weekStartsOn:code})}
                className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50">
                <span className="flex-1 text-left text-sm font-medium text-gray-800">{code===0?tr('weekStartSunday'):tr('weekStartMonday')}</span>
                {(settings.weekStartsOn??0)===code&&<AppIcons.checkSquare size={18} className="text-[var(--c-primary)] shrink-0"/>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if(sub==='fontSize') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('fontSizeRowTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mt-6">
          {(['small','standard','large','xlarge'] as FontSize[]).map((code,i)=>(
            <div key={code}>
              {i>0&&<div className="h-px bg-gray-100 mx-4"/>}
              <button onClick={()=>onSettings({...settings,fontSize:code})}
                className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50">
                <span className="flex-1 text-left text-sm font-medium text-gray-800">{{small:tr('fontSizeSmall'),standard:tr('fontSizeStandard'),large:tr('fontSizeLarge'),xlarge:tr('fontSizeXLarge')}[code]}</span>
                {(settings.fontSize??'standard')===code&&<AppIcons.checkSquare size={18} className="text-[var(--c-primary)] shrink-0"/>}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if(sub==='themeColor') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('themeColorRowTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 px-1 mb-4 mt-6">{tr('themeColorScreenSubtitle')}</p>
        <div className="grid grid-cols-4 gap-4">
          {(()=>{const effectiveTheme=THEMES.some(th=>th.id===settings.theme)?(settings.theme??'mint'):'mint';return THEMES.map(t=>{
            const selected=effectiveTheme===t.id;
            const isFree=t.id==='mint';
            return (
              <button key={t.id} onClick={()=>{if(!isPremium&&!isFree){setProPrompt(tr('proFeatureThemeColor'));return;}onSettings({...settings,theme:t.id});}}
                className="flex flex-col items-center gap-2 py-3">
                <div className="relative w-14 h-14">
                  <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{background:t.color}}>
                    {selected&&(
                      <div className="w-7 h-7 bg-white rounded-full flex items-center justify-center shadow">
                        <svg width="12" height="9" viewBox="0 0 12 9" fill="none">
                          <path d="M1 4L4.5 7.5L11 1" stroke={t.color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      </div>
                    )}
                  </div>
                  {!isFree&&!isPremium&&(
                    <div className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-white border border-gray-200 flex items-center justify-center shadow z-10">
                      <AppIcons.lock size={10} className="text-gray-400"/>
                    </div>
                  )}
                </div>
                <span className={`text-xs text-center leading-tight ${selected?'font-bold text-gray-900':'text-gray-500'}`}>{language==='ja'?t.name:language==='ko'?t.nameKo:language==='zh-TW'?t.nameZhTw:language==='es'?t.nameEs:language==='pt'?t.namePt:language==='vi'?t.nameVi:language==='th'?t.nameTh:language==='id'?t.nameId:t.nameEn}</span>
                {!isFree&&!isPremium&&<span className="text-[8px] font-bold text-gray-400 border border-gray-300 rounded px-1 py-0.5 leading-none">PRO</span>}
              </button>
            );
          });})()}
        </div>
      </div>
    </div>
  );

  if(sub==='appIcon') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('appIconRowTitle'))}{proSheet}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 px-1 mb-4 mt-6">{tr('appIconScreenSubtitle')}</p>
        <div className="grid grid-cols-3 gap-4">
          {APP_ICONS.map(ic=>{
            const selected=(settings.appIcon??'mint')===ic.id;
            const isFree=ic.id==='mint';
            return (
              <button key={ic.id} onClick={()=>{if(!isPremium&&!isFree){setProPrompt(tr('proFeatureAppIcon'));return;}onSettings({...settings,appIcon:ic.id});setNativeAppIcon(ic.id);}}
                className="flex flex-col items-center gap-2 py-3">
                <div className="relative w-14 h-14">
                  <div className="w-14 h-14 rounded-[16px] overflow-hidden">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/app-icons/${ic.file}`} alt={ic.name} className="w-full h-full object-cover"/>
                    {selected&&(
                      <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                        <div className="w-7 h-7 bg-white rounded-full flex items-center justify-center shadow">
                          <svg width="12" height="9" viewBox="0 0 12 9" fill="none">
                            <path d="M1 4L4.5 7.5L11 1" stroke="#1F1F1F" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                          </svg>
                        </div>
                      </div>
                    )}
                  </div>
                  {!isFree&&!isPremium&&(
                    <div className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-white border border-gray-200 flex items-center justify-center shadow z-10">
                      <AppIcons.lock size={10} className="text-gray-400"/>
                    </div>
                  )}
                </div>
                <span className={`text-xs text-center leading-tight ${selected?'font-bold text-gray-900':'text-gray-500'}`}>{language==='ja'?ic.name:language==='ko'?ic.nameKo:language==='zh-TW'?ic.nameZhTw:language==='es'?ic.nameEs:language==='pt'?ic.namePt:language==='vi'?ic.nameVi:language==='th'?ic.nameTh:language==='id'?ic.nameId:ic.nameEn}</span>
                {!isFree&&!isPremium&&<span className="text-[8px] font-bold text-gray-400 border border-gray-300 rounded px-1 py-0.5 leading-none">PRO</span>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  if(sub==='lifePatterns') {
    const weekStartsOn=settings.weekStartsOn??0;
    const PATTERN_COLORS=['#94CFC8','#C4888E','#6A8FAF','#7A9E8A','#C4A44A','#8F82B8','#C47A5E','#A67899'];
    const daysInMonth=(y:number,m:number)=>new Date(y,m+1,0).getDate();
    const firstDow=(y:number,m:number)=>monthFirstOffset(new Date(y,m,1).getDay(),weekStartsOn);
    const totalDays=daysInMonth(lpVm.year,lpVm.month);
    const startDow=firstDow(lpVm.year,lpVm.month);
    const calNulls:Array<number|null>=Array(startDow).fill(null);
    const calDays:Array<number|null>=Array.from({length:totalDays},(_,i)=>i+1);
    const calCells:Array<number|null>=[...calNulls,...calDays];
    while(calCells.length%7!==0) calCells.push(null);
    const cellDate=(day:number)=>`${lpVm.year}-${String(lpVm.month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('rowLifePatternsTitle'))}{proSheet}
        <div className="flex-1 overflow-y-auto px-4 pb-10">
          {!isPremium&&<p className="text-xs text-gray-400 px-1 mt-4 mb-2">{tr('lifePatternsFreeLimitNote')}</p>}
          <p className="text-xs text-gray-400 px-1 mb-1 mt-6">{tr('lifePatternsIntro1')}</p>
          <p className="text-xs text-gray-400 px-1 mb-2">{tr('lifePatternsIntro2')}</p>
          <div className="bg-white rounded-2xl overflow-hidden shadow-sm mb-1">
            {lifePatterns.length===0&&!lpAddMode&&(
              <p className="text-sm text-gray-400 text-center py-6">{tr('noPatternsYet')}</p>
            )}
            {lifePatterns.map((pat,i)=>(
              <div key={pat.id} className={`px-4 py-3 flex items-center gap-3${i<lifePatterns.length-1||lpAddMode?' border-b border-gray-100':''}`}>
                {lpEditId===pat.id ? (
                  <div className="flex-1 flex flex-col gap-2">
                    <input autoFocus value={lpEditName}
                      onChange={e=>setLpEditName(e.target.value)}
                      className="text-[15px] border-b border-gray-200 outline-none bg-transparent text-gray-900 py-0.5"/>
                    <div className="flex gap-3 items-center">
                      <input type="time" value={lpEditWake}
                        onChange={e=>setLpEditWake(e.target.value)}
                        className="border border-gray-200 rounded-xl px-2 py-1 text-xs bg-gray-50"/>
                      <span className="text-xs text-gray-400">〜</span>
                      <input type="time" value={lpEditSleep}
                        onChange={e=>setLpEditSleep(e.target.value)}
                        className="border border-gray-200 rounded-xl px-2 py-1 text-xs bg-gray-50"/>
                    </div>
                    <div className="flex gap-1.5 flex-wrap">
                      {PATTERN_COLORS.map(c=>(
                        <button key={c} onClick={()=>setLpEditColor(c)}
                          style={{background:c}}
                          className={`w-6 h-6 rounded-full border-2 ${lpEditColor===c?'border-gray-700':'border-transparent'}`}/>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <button onClick={()=>setLpEditConfirmId(pat.id)}
                        className="flex-1 py-2 rounded-xl text-xs font-semibold bg-[var(--c-primary)] text-white">{tr('confirmButton')}</button>
                      <button onClick={()=>setLpEditId(null)}
                        className="flex-1 py-2 rounded-xl text-xs font-semibold bg-gray-100 text-gray-500">{tr('cancelButton')}</button>
                    </div>
                    <button onClick={()=>setLpDeleteId(pat.id)}
                      className="text-xs font-semibold text-[#D97A7A] text-center py-1">{tr('deletePatternButton')}</button>
                  </div>
                ) : (
                  <>
                    <button onClick={()=>setLpActivePat(lpActivePat===pat.id?null:pat.id)}
                      className="flex items-center gap-3 flex-1 min-w-0">
                      <div className="w-4 h-4 rounded-full shrink-0" style={{background:pat.color}}/>
                      <div className="flex-1 min-w-0 text-left">
                        <p className={`text-[15px] font-medium ${lpActivePat===pat.id?'text-[var(--c-primary)]':'text-gray-900'}`}>{pat.name}</p>
                        <p className="text-xs text-gray-400">{pat.wakeTime} {tr('timelineWake')} / {pat.sleepTime} {tr('timelineSleep')}</p>
                      </div>
                      {lpActivePat===pat.id&&<AppIcons.checkCircle size={18} className="text-[var(--c-primary)] shrink-0"/>}
                    </button>
                    <button onClick={()=>{setLpEditId(pat.id);setLpEditName(pat.name);setLpEditWake(pat.wakeTime);setLpEditSleep(pat.sleepTime);setLpEditColor(pat.color);}}
                      className="text-xs text-gray-400 font-medium px-2 py-1 shrink-0">{tr('editButton')}</button>
                  </>
                )}
              </div>
            ))}
            {lpAddMode&&(
              <div className="px-4 py-3 flex flex-col gap-2">
                <input autoFocus value={lpNewName} onChange={e=>setLpNewName(e.target.value)}
                  placeholder={tr('patternNamePlaceholder')}
                  className="text-[15px] border-b border-gray-200 outline-none bg-transparent text-gray-900 placeholder-gray-300 py-0.5"/>
                <div className="flex gap-3 items-center">
                  <input type="time" value={lpNewWake} onChange={e=>setLpNewWake(e.target.value)}
                    className="border border-gray-200 rounded-xl px-2 py-1 text-xs bg-gray-50"/>
                  <span className="text-xs text-gray-400">〜</span>
                  <input type="time" value={lpNewSleep} onChange={e=>setLpNewSleep(e.target.value)}
                    className="border border-gray-200 rounded-xl px-2 py-1 text-xs bg-gray-50"/>
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {PATTERN_COLORS.map(c=>(
                    <button key={c} onClick={()=>setLpNewColor(c)}
                      style={{background:c}}
                      className={`w-6 h-6 rounded-full border-2 ${lpNewColor===c?'border-gray-700':'border-transparent'}`}/>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button onClick={()=>{
                    if(!lpNewName.trim()) return;
                    const np:LifePattern={id:uid(),name:lpNewName.trim(),wakeTime:lpNewWake,sleepTime:lpNewSleep,color:lpNewColor};
                    onLifePatterns([...lifePatterns,np]);
                    setLpNewName('');setLpAddMode(false);
                  }} className="flex-1 py-2 rounded-xl text-xs font-semibold bg-[var(--c-primary)] text-white">{tr('addButton')}</button>
                  <button onClick={()=>setLpAddMode(false)}
                    className="flex-1 py-2 rounded-xl text-xs font-semibold bg-gray-100 text-gray-500">{tr('cancelButton')}</button>
                </div>
              </div>
            )}
          </div>
          {!lpAddMode&&(
            <button onClick={()=>{if(!isPremium&&lifePatterns.length>=1){setProPrompt(tr('proFeatureLifePatterns'));return;}setLpAddMode(true);setLpNewName('');setLpNewWake('07:00');setLpNewSleep('23:00');setLpNewColor('#94CFC8');}}
              className="w-full py-3 rounded-2xl text-sm font-semibold text-[var(--c-primary)] bg-white shadow-sm mb-5">{tr('addPatternButton')}</button>
          )}

          {/* Calendar — always visible */}
          <div className="bg-white rounded-2xl overflow-hidden shadow-sm mb-3">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
              <button onClick={()=>setLpVm(prev=>shiftMonth(prev.year,prev.month,-1))}
                className="w-8 h-8 flex items-center justify-center rounded-full active:bg-gray-100">
                <AppIcons.caretLeft size={16} className="text-gray-600"/>
              </button>
              <p className="text-[15px] font-semibold text-gray-900">{language==='ja'?`${lpVm.year}年${lpVm.month+1}月`:language==='ko'?`${lpVm.year}년 ${lpVm.month+1}월`:language==='zh-TW'?`${lpVm.year}年${lpVm.month+1}月`:language==='es'?`${MONTH_NAMES_ES[lpVm.month]} de ${lpVm.year}`:language==='pt'?`${MONTH_NAMES_PT[lpVm.month]} de ${lpVm.year}`:language==='vi'?`Tháng ${lpVm.month+1}, ${lpVm.year}`:language==='th'?`${MONTH_NAMES_TH[lpVm.month]} ${lpVm.year}`:language==='id'?`${MONTH_NAMES_ID[lpVm.month]} ${lpVm.year}`:`${MONTH_NAMES_EN[lpVm.month]} ${lpVm.year}`}</p>
              <button onClick={()=>setLpVm(prev=>shiftMonth(lpVm.year,lpVm.month,1))}
                className="w-8 h-8 flex items-center justify-center rounded-full active:bg-gray-100">
                <AppIcons.caretRight size={16} className="text-gray-600"/>
              </button>
            </div>
            <div className="grid grid-cols-7 px-2 pt-2">
              {weekDayOrder(weekStartsOn).map(dow=>(
                <div key={dow} className="text-center text-xs text-gray-400 pb-1">{dayNameFor(language,dow)}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 px-2 pb-3">
              {calCells.map((day,idx)=>{
                if(!day) return <div key={idx}/>;
                const ds=cellDate(day);
                const patId=patternOverrides[ds]??null;
                const cellPat=patId?lifePatterns.find(p=>p.id===patId)??null:null;
                const isToday=ds===_lpToday;
                return (
                  <button key={idx}
                    onClick={()=>{ if(!lpActivePat) return; onApplyPattern([ds],lpActivePat===patId?null:lpActivePat); }}
                    className="flex flex-col items-center py-1 rounded-xl active:bg-gray-50">
                    <span className={`text-sm w-8 h-8 flex items-center justify-center rounded-full font-medium
                      ${isToday&&!cellPat?'bg-gray-100 text-gray-900':''}
                      ${cellPat?'text-white':'text-gray-700'}
                    `} style={cellPat?{background:cellPat.color}:undefined}>{day}</span>
                    {cellPat&&(
                      <span className="text-[9px] leading-tight text-center mt-0.5 max-w-[40px] truncate" style={{color:cellPat.color}}>{cellPat.name}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        {lpDeleteId&&(()=>{const dp=lifePatterns.find(p=>p.id===lpDeleteId);const affectedDates=Object.keys(patternOverrides).filter(d=>patternOverrides[d]===lpDeleteId);return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setLpDeleteId(null)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteNamedConfirmTitle').replace('{name}',()=>dp?.name??'')}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">
                {affectedDates.length>0?tr('deletePatternAffectedBody').replace('{n}',String(affectedDates.length)):tr('deletePatternSimpleBody')}
              </p>
              <div className="flex flex-col gap-3">
                <button onClick={()=>{
                  if(affectedDates.length>0) onApplyPattern(affectedDates,null);
                  onLifePatterns(lifePatterns.filter(p=>p.id!==lpDeleteId));
                  setLpEditId(null);
                  if(lpActivePat===lpDeleteId) setLpActivePat(null);
                  setLpDeleteId(null);
                }} className="w-full py-3.5 rounded-2xl bg-[#D97A7A] text-white text-[15px] font-semibold">{tr('deleteTaskButton')}</button>
                <button onClick={()=>setLpDeleteId(null)} className="w-full py-3.5 rounded-2xl bg-gray-50 text-gray-500 text-[15px] font-semibold">{tr('cancelButton')}</button>
              </div>
            </div>
          </div>
        );})()}
        {lpEditConfirmId&&(()=>{const dp=lifePatterns.find(p=>p.id===lpEditConfirmId);const affectedDates=Object.keys(patternOverrides).filter(d=>patternOverrides[d]===lpEditConfirmId);return(
          <div className="fixed inset-0 z-[100] flex items-end justify-center lg:items-center" onClick={()=>setLpEditConfirmId(null)}>
            <div className="absolute inset-0 bg-black/40"/>
            <div className="relative bg-white rounded-t-2xl lg:rounded-b-2xl w-full max-w-md px-6 pt-6 pb-10" onClick={e=>e.stopPropagation()}>
              <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('changePatternConfirmTitle').replace('{name}',()=>dp?.name??'')}</p>
              <p className="text-center text-[13px] text-gray-400 mb-6">
                {affectedDates.length>0?tr('changePatternAffectedBody').replace('{n}',String(affectedDates.length)):tr('changePatternSimpleBody')}
              </p>
              <div className="flex flex-col gap-3">
                <button onClick={()=>{
                  onLifePatterns(lifePatterns.map(p=>p.id===lpEditConfirmId?{...p,name:lpEditName.trim()||p.name,wakeTime:lpEditWake,sleepTime:lpEditSleep,color:lpEditColor}:p));
                  setLpEditConfirmId(null);
                  setLpEditId(null);
                }} className="w-full py-3.5 rounded-2xl bg-[var(--c-primary)] text-white text-[15px] font-semibold">{tr('changeButton')}</button>
                <button onClick={()=>setLpEditConfirmId(null)} className="w-full py-3.5 rounded-2xl bg-gray-50 text-gray-500 text-[15px] font-semibold">{tr('cancelButton')}</button>
              </div>
            </div>
          </div>
        );})()}
      </div>
    );
  }

  if(sub==='wakeSleep') {
    const PATTERN_COLORS=['#94CFC8','#C4888E','#6A8FAF','#7A9E8A','#C4A44A','#8F82B8','#C47A5E','#A67899'];
    const daysInMonth=(y:number,m:number)=>new Date(y,m+1,0).getDate();
    const firstDow=(y:number,m:number)=>new Date(y,m,1).getDay();
    const totalDays=daysInMonth(lpVm.year,lpVm.month);
    const startDow=firstDow(lpVm.year,lpVm.month);
    const calNulls:Array<number|null>=Array(startDow).fill(null);
    const calDays:Array<number|null>=Array.from({length:totalDays},(_,i)=>i+1);
    const calCells:Array<number|null>=[...calNulls,...calDays];
    while(calCells.length%7!==0) calCells.push(null);
    const cellDate=(day:number)=>`${lpVm.year}-${String(lpVm.month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
    return (
      <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
        {subHeader(tr('rowWakeSleepTitle'))}{proSheet}
        <div className="flex-1 overflow-y-auto px-4 pb-10">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('timeSettingsSectionLabel')}</p>
          <div className="bg-white rounded-2xl overflow-hidden shadow-sm mb-5">
            <div className="px-4 py-4 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-3">
                <button onClick={()=>{if(!isPremium){setProPrompt(tr('proFeatureWakeSleepColor'));return;}setColorPicking(colorPicking==='wake'?null:'wake');}} className="relative shrink-0">
                  <div className="w-9 h-9 rounded-full flex items-center justify-center" style={{background:settings.wakeColor||'var(--c-primary)'}}>
                    <AppIcons.wake size={16} className="text-white"/>
                  </div>
                  <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 bg-white rounded-full flex items-center justify-center shadow border border-gray-100">
                    <AppIcons.pencil size={9} className="text-gray-500"/>
                  </div>
                </button>
                <input type="time" value={settings.wakeTime}
                  onChange={e=>onSettings({...settings,wakeTime:e.target.value})}
                  className="border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              </div>
              <span className="text-gray-300 text-sm">〜</span>
              <div className="flex items-center gap-3">
                <button onClick={()=>{if(!isPremium){setProPrompt(tr('proFeatureWakeSleepColor'));return;}setColorPicking(colorPicking==='sleep'?null:'sleep');}} className="relative shrink-0">
                  <div className="w-9 h-9 rounded-full flex items-center justify-center" style={{background:settings.sleepColor||'var(--c-primary)'}}>
                    <AppIcons.sleep size={16} className="text-white"/>
                  </div>
                  <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 bg-white rounded-full flex items-center justify-center shadow border border-gray-100">
                    <AppIcons.pencil size={9} className="text-gray-500"/>
                  </div>
                </button>
                <input type="time" value={settings.sleepTime}
                  onChange={e=>onSettings({...settings,sleepTime:e.target.value})}
                  className="border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              </div>
            </div>
            {colorPicking&&(
              <div className="px-4 pb-4 border-t border-gray-100 pt-3">
                <p className="text-xs text-gray-400 mb-2 flex items-center gap-1.5">{colorPicking==='wake'?tr('wakeIconColorLabel'):tr('sleepIconColorLabel')}<span className="inline-flex items-center gap-0.5 border border-gray-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-gray-400 leading-none tracking-wide">★ PRO</span></p>
                <div className="flex flex-wrap gap-2">
                  {['#94CFC8',...TASK_COLORS.filter(Boolean)].map((c,i)=>{
                    const cur=colorPicking==='wake'?(settings.wakeColor||'#94CFC8'):(settings.sleepColor||'#94CFC8');
                    return <button key={i} onClick={()=>{onSettings({...settings,[colorPicking==='wake'?'wakeColor':'sleepColor']:c});setColorPicking(null);}}
                      className={`w-8 h-8 rounded-full border-2 transition-all ${cur===c?'border-gray-700 scale-110':'border-transparent'}`}
                      style={{background:c}}/>;
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
            <div className="px-4 py-4">
              <p className="text-sm font-medium text-gray-800 mb-1">{tr('dailyOverrideTitle')}</p>
              <p className="text-xs text-gray-400 mb-3 leading-relaxed">{tr('dailyOverrideBody')}</p>
              <button onClick={()=>setSub('lifePatterns')}
                className="w-full py-2.5 rounded-xl text-sm font-semibold bg-gray-100 text-gray-700 active:bg-gray-200">
                {tr('goToLifePatternsButton')}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if(sub==='account') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowAccountTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 px-1 mb-2 mt-4 leading-relaxed">{tr('accountIntro')}</p>
        {!isPremium&&(
          <p className="text-xs text-gray-400 px-1 mb-4 flex items-center gap-1.5">
            {tr('proFeatureRealtimeSync')}
            <span className="inline-flex items-center gap-0.5 border border-gray-300 rounded px-1.5 py-0.5 text-[10px] font-bold text-gray-400 leading-none tracking-wide">★ PRO</span>
          </p>
        )}

        {cloudUser ? (
          <>
            <div className="bg-white rounded-2xl shadow-sm px-4 py-4 flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-[var(--c-primary)]/10 flex items-center justify-center shrink-0">
                <AppIcons.link size={18} className="text-[var(--c-primary)]"/>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[11px] font-semibold text-[var(--c-primary)]">{tr('accountSignedInTitle')}</p>
                <p className="text-sm font-medium text-gray-900 truncate">{cloudUser.email||cloudUser.displayName||cloudUser.uid}</p>
              </div>
            </div>

            <div className="bg-white rounded-2xl shadow-sm px-4 py-3.5 mt-3 flex items-center gap-2">
              {migrationStatus==='syncing'&&(<><AppIcons.clock size={16} className="text-gray-400 shrink-0"/><p className="text-sm text-gray-500">{tr('accountSyncingStatus')}</p></>)}
              {migrationStatus==='done'&&(<><AppIcons.checkSquare size={16} className="text-[var(--c-primary)] shrink-0"/><p className="text-sm text-gray-700">{tr('accountSyncedStatus')}</p></>)}
              {migrationStatus==='error'&&(
                <>
                  <AppIcons.smileySad size={16} className="text-[#D97A7A] shrink-0"/>
                  <p className="text-sm text-[#D97A7A] flex-1">{tr('accountSyncErrorStatus')}</p>
                  <button onClick={()=>onGoogleSignIn()} className="text-xs font-semibold text-[var(--c-primary)] shrink-0">{tr('accountSyncRetryButton')}</button>
                </>
              )}
              {migrationStatus==='idle'&&(<><AppIcons.checkSquare size={16} className="text-gray-300 shrink-0"/><p className="text-sm text-gray-400">{tr('accountSyncedStatus')}</p></>)}
            </div>

            {!isPremium&&(
              <button onClick={()=>setProPrompt(tr('proFeatureRealtimeSync'))}
                className="w-full bg-white rounded-2xl shadow-sm px-4 py-3.5 mt-3 flex items-center gap-2 text-left active:bg-gray-50">
                <AppIcons.lock size={16} className="text-gray-300 shrink-0"/>
                <p className="text-sm text-gray-500 flex-1">{tr('accountRealtimeSyncProNotice')}</p>
                <AppIcons.caretRight size={14} className="text-gray-300 shrink-0"/>
              </button>
            )}

            <button onClick={onSignOut}
              className="w-full bg-white rounded-2xl shadow-sm px-4 py-3.5 mt-3 text-sm font-semibold text-[#D97A7A] active:bg-gray-50">
              {tr('accountSignOutButton')}
            </button>

            <button onClick={()=>{setDeleteAccountError(false);setDeleteAccountConfirm(true);}}
              className="w-full mt-3 py-3 text-sm text-gray-400 font-medium active:bg-gray-50 rounded-2xl">
              {tr('deleteAccountButton')}
            </button>
          </>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
            <button onClick={onGoogleSignIn}
              className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50">
              <AppIcons.link size={18} className="text-gray-400 shrink-0"/>
              <span className="flex-1 text-left text-sm font-semibold text-gray-800">{tr('accountSignInGoogle')}</span>
            </button>
            {/* Appleログインは一旦オフにしてGoogleのみに一本化（ユーザー判断、App Store
                ガイドライン4.8の要件を気にせず様子を見る）。Androidは元々AppleのSDKが
                無く未対応だった。ネイティブ側のAppleAuthPlugin等のコードは変更していない
                ので、復活させる時はこの false&& を外すだけでよい */}
            {false&&(
              <button onClick={onAppleSignIn} className="w-full flex items-center gap-3 px-4 py-3.5 active:bg-gray-50">
                <AppIcons.link size={18} className="text-gray-400 shrink-0"/>
                <span className="flex-1 text-left text-sm font-semibold text-gray-800">{tr('accountSignInApple')}</span>
              </button>
            )}
          </div>
        )}
      </div>
      {deleteAccountConfirm&&(
        <div className="fixed inset-0 z-[100] bg-black/40 flex items-end justify-center lg:items-center" onClick={()=>{if(!deletingAccount) setDeleteAccountConfirm(false);}}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-center text-[17px] font-semibold text-gray-900 mb-1">{tr('deleteAccountConfirmTitle')}</p>
            <p className="text-center text-sm text-gray-500 mb-6 leading-relaxed">{tr('deleteAccountConfirmBody')}</p>
            {deleteAccountError&&<p className="text-center text-sm text-[#D97A7A] mb-4">{tr('deleteAccountError')}</p>}
            <div className="grid grid-cols-2 gap-3">
              <button onClick={()=>setDeleteAccountConfirm(false)} disabled={deletingAccount}
                className="py-2.5 bg-gray-100 text-gray-900 rounded-xl text-sm font-semibold disabled:opacity-50">{tr('cancelButton')}</button>
              <button onClick={runDeleteAccount} disabled={deletingAccount}
                className="py-2.5 bg-[#D97A7A] text-white rounded-xl text-sm font-semibold disabled:opacity-50">
                {deletingAccount?tr('deleteAccountInProgress'):tr('deleteAccountButton')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );


  if(sub==='devMode') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader('開発者モード')}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 px-1 mb-4 mt-4 leading-relaxed">
          ここでの変更はRevenueCatや実際のOS権限を変えるものではなく、アプリの見た目だけを一時的に切り替えます。
        </p>

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2">プラン</p>
        <div className="bg-white rounded-2xl shadow-sm p-3 mb-6 flex gap-2">
          <button onClick={()=>setDevPlan('free')}
            className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${devPlan==='free'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>Free</button>
          <button onClick={()=>setDevPlan('premium')}
            className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${devPlan==='premium'?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>Premium</button>
          <button onClick={()=>setDevPlan(null)}
            className={`flex-1 py-2.5 rounded-xl text-sm font-semibold transition-colors ${devPlan===null?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>実際の状態</button>
        </div>

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2">アプリ状態</p>
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden mb-6">
          <div className="flex items-center justify-between px-4 py-3.5 border-b border-gray-100">
            <div className="flex-1 min-w-0 pr-3">
              <p className="text-sm font-medium text-gray-800">初回起動</p>
              <p className="text-xs text-gray-400 mt-0.5">OFFにするとオンボーディングからやり直せます</p>
            </div>
            <button onClick={toggleFirstLaunch}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${firstLaunchDone?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${firstLaunchDone?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          <div className="flex items-center justify-between px-4 py-3.5 border-b border-gray-100">
            <div className="flex-1 min-w-0 pr-3">
              <p className="text-sm font-medium text-gray-800">プロダクトツアー</p>
              <p className="text-xs text-gray-400 mt-0.5">OFFにするとツアーを再表示できます</p>
            </div>
            <button onClick={toggleTour}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${tourDone?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${tourDone?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          <div className="flex items-center justify-between px-4 py-3.5">
            <div className="flex-1 min-w-0 pr-3">
              <p className="text-sm font-medium text-gray-800">新機能のお知らせ</p>
              <p className="text-xs text-gray-400 mt-0.5">OFFにするとアップデート後お知らせポップアップを再表示できます</p>
            </div>
            <button onClick={toggleAnnouncementsSeen}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${announcementsSeen?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${announcementsSeen?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
        </div>
        <p className="text-[11px] text-gray-300 px-1 mb-6 -mt-4">切り替えるとアプリが再読み込みされます</p>

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2">権限</p>
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3.5 border-b border-gray-100">
            <p className="text-sm font-medium text-gray-800">通知許可</p>
            <button onClick={toggleNotifGranted}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${notifGranted?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${notifGranted?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
          <div className="flex items-center justify-between px-4 py-3.5">
            <p className="text-sm font-medium text-gray-800">位置情報許可</p>
            <button onClick={toggleLocGranted}
              className={`relative w-10 h-6 rounded-full transition-colors shrink-0 ${locGranted?'bg-[var(--c-primary)]':'bg-gray-200'}`}>
              <span className={`absolute top-0.5 w-5 h-5 bg-white rounded-full shadow transition-all ${locGranted?'left-[18px]':'left-0.5'}`}/>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if(sub==='premium') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader('PRO')}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="mt-6 mb-4 text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-[var(--c-primary)]/10 mb-3">
            <AppIcons.star size={32} className="text-[var(--c-primary)]"/>
          </div>
          <p className="text-lg font-bold text-gray-900">{tr('proUpgradeTitle')}</p>
          <p className="text-sm text-gray-500 mt-1">{tr('proUpgradeSubtitle')}</p>
        </div>

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2">{tr('proFeatureListLabel')}</p>
        <div className="bg-white rounded-2xl overflow-hidden shadow-sm mb-4">
          <div className="grid px-4 py-2.5 bg-gray-50 border-b border-gray-100" style={{gridTemplateColumns:'1fr 80px 80px'}}>
            <p className="text-xs font-semibold text-gray-500">{tr('proHeaderFeature')}</p>
            <p className="text-xs font-semibold text-gray-500 text-center">{tr('proHeaderFree')}</p>
            <p className="text-xs font-bold text-[var(--c-primary)] text-center">PRO</p>
          </div>
          {[
            {label:tr('rowLifePatternsTitle'),     free:tr('proValCount1'),       pro:tr('proValUnlimited')},
            {label:tr('rowBulkInputTitle'),         free:tr('proValOncePerMonth'), pro:tr('proValUnlimited')},
            {label:tr('rowTagsTitle'),              free:tr('proValCount2'),       pro:tr('proValUnlimited')},
            {label:tr('rowTabsTitle'),              free:tr('proValCount1'),       pro:tr('proValUnlimited')},
            {label:tr('proFeatureCustomRecurrence'), free:tr('proValBasicOnly'),   pro:tr('proValFull')},
            {label:tr('themeColorRowTitle'),        free:tr('proValMintOnly'),     pro:tr('proVal9Colors')},
            {label:tr('proFeatureAppIconChange'),   free:'×',                     pro:tr('proValSupported')},
            {label:tr('proFeatureWakeSleepIconColor'), free:'×',                  pro:tr('proValSupported')},
            {label:tr('fieldLocationNotify'),       free:'×',                     pro:tr('proValSupported')},
            {label:tr('rowLaterAlertTitle'),        free:tr('proValDefaultOnly'),  pro:tr('proValFull')},
            {label:tr('proFeatureDeadline'),        free:'×',                     pro:tr('proValSupported')},
            {label:tr('proFeatureLaterLocationNotify'), free:'×',                 pro:tr('proValSupported')},
            {label:tr('rowForgetAlertTitle'),       free:'×',                     pro:tr('proValSupported')},
            {label:tr('proFeatureVoiceInput'),      free:'×',                     pro:tr('proValSupported')},
            {label:tr('proFeatureFollowUp'),        free:'×',                     pro:tr('proValSupported')},
            {label:tr('proFeatureRealtimeSync'),    free:'×',                     pro:tr('proValSupported')},
          ].map(({label,free,pro},i,arr)=>(
            <div key={i} className={`grid items-center px-4 py-3${i<arr.length-1?' border-b border-gray-100':''}`} style={{gridTemplateColumns:'1fr 80px 80px'}}>
              <p className="text-sm text-gray-800">{label}</p>
              <p className={`text-xs text-center break-words ${free==='×'?'text-gray-300':'text-gray-500'}`}>{free}</p>
              <p className="text-xs font-semibold text-[var(--c-primary)] text-center break-words">{pro}</p>
            </div>
          ))}
        </div>

        {isPremium ? (
          <div className="bg-white rounded-2xl px-4 py-5 shadow-sm text-center">
            <p className="text-sm font-bold text-[var(--c-primary)] mb-1">{tr('proActiveTitle')}</p>
            <p className="text-xs text-gray-400">{tr('proActiveDesc')}</p>
          </div>
        ) : (
          <>
            <div className="bg-white rounded-2xl px-4 py-5 shadow-sm mb-3">
              <p className="text-[13px] font-semibold text-gray-400 text-center mb-3">{tr('proPricingLabel')}</p>
              <div className="rounded-xl px-4 py-4 text-center border border-gray-100" style={{background:'color-mix(in srgb, var(--c-primary) 8%, white)'}}>
                {trialEligible ? (
                  <>
                    <p className="text-sm font-bold mb-1" style={{color:'var(--c-primary)'}}>{tr('proTrialTitle')}</p>
                    <p className="text-xs text-gray-400 mb-1">{tr('proTrialAfter')}</p>
                    <p className="text-2xl font-bold" style={{color:'var(--c-primary)'}}>{priceString??'¥200'}</p>
                    <p className="text-xs text-gray-400 mt-1">{tr('proTrialCancelNote')}</p>
                    <p className="text-xs text-gray-400">{tr('proTrialNewUsersNote')}</p>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-gray-400 mb-1">{tr('proMonthlyPriceLabel')}</p>
                    <p className="text-2xl font-bold" style={{color:'var(--c-primary)'}}>{priceString??'¥200'}</p>
                    <p className="text-xs text-gray-400 mt-1">{tr('proTrialCancelNote')}</p>
                  </>
                )}
              </div>
            </div>
            <button
              disabled={isPurchasing}
              onClick={async()=>{try{await purchase();}catch{alert(tr('proPurchaseFailedAlert'));}}}
              className="w-full py-4 rounded-2xl text-[15px] font-bold text-white mb-2 active:opacity-80 disabled:opacity-50"
              style={{background:'var(--c-primary)'}}
            >
              {isPurchasing?tr('proProcessingLabel'):trialEligible?tr('proStartTrialButton'):tr('proSubscribeButton')}
            </button>
            <button
              onClick={async()=>{const ok=await restore();if(!ok)alert(tr('proRestoreNotFoundAlert'));}}
              className="w-full py-2.5 text-sm text-gray-400 text-center"
            >
              {tr('proRestoreButton')}
            </button>
          </>
        )}
      </div>
    </div>
  );

  if(sub==='privacy') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowPrivacyTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 mt-4 mb-3 px-1">{tr('legalLastUpdated')}</p>
        {([
          {title:tr('privacyAboutTitle'),body:tr('privacyAboutBody')},
          {title:tr('privacyCollectTitle'),body:tr('privacyCollectBody')},
          {title:tr('privacyPurposeTitle'),body:tr('privacyPurposeBody')},
          {title:tr('privacyThirdPartyTitle'),body:tr('privacyThirdPartyBody')},
          {title:tr('privacyDataMgmtTitle'),body:tr('privacyDataMgmtBody')},
          {title:tr('privacyRevisionTitle'),body:tr('privacyRevisionBody')},
        ] as {title:string;body:string}[]).map(({title,body},i,arr)=>(
          <div key={i} className={`bg-white rounded-2xl shadow-sm px-4 py-4 mb-3`}>
            <p className="text-[15px] font-bold text-gray-900 mb-2">{title}</p>
            <p className="text-[14px] text-gray-500 leading-relaxed whitespace-pre-line">{body}</p>
          </div>
        ))}
      </div>
    </div>
  );

  if(sub==='terms') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowTermsTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <p className="text-xs text-gray-400 mt-4 mb-3 px-1">{tr('legalLastUpdated')}</p>
        {([
          {title:tr('termsIntroTitle'),body:tr('termsIntroBody')},
          {title:tr('termsConditionsTitle'),body:tr('termsConditionsBody')},
          {title:tr('termsDisclaimerTitle'),body:tr('termsDisclaimerBody')},
          {title:tr('termsIpTitle'),body:tr('termsIpBody')},
          {title:tr('termsChangesTitle'),body:tr('termsChangesBody')},
          {title:tr('termsRevisionTitle'),body:tr('termsRevisionBody')},
        ] as {title:string;body:string}[]).map(({title,body},i,arr)=>(
          <div key={i} className="bg-white rounded-2xl shadow-sm px-4 py-4 mb-3">
            <p className="text-[15px] font-bold text-gray-900 mb-2">{title}</p>
            <p className="text-[14px] text-gray-500 leading-relaxed whitespace-pre-line">{body}</p>
          </div>
        ))}
      </div>
    </div>
  );

  if(sub==='support') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowFaqTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="mt-4 bg-white rounded-2xl overflow-hidden shadow-sm">
          {([
            {q:tr('faqQ1'),a:tr('faqA1')},
            {q:tr('faqQ2'),a:tr('faqA2')},
            {q:tr('faqQ3'),a:tr('faqA3')},
            {q:tr('faqQ4'),a:tr('faqA4')},
            {q:tr('faqQ5'),a:tr('faqA5')},
            {q:tr('faqQ6'),a:tr('faqA6')},
          ] as {q:string;a:string}[]).map(({q,a},i,arr)=>(
            <div key={i} className={i<arr.length-1?'border-b border-gray-100':''}>
              <div className="px-4 py-4">
                <p className="text-[15px] font-semibold text-gray-900 mb-1.5">Q. {q}</p>
                <p className="text-[14px] text-gray-500 leading-relaxed">A. {a}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if(sub==='contact') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowContactTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="mt-4 rounded-2xl shadow-sm px-4 py-5" style={{background:'#06C755'}}>
          <div className="flex items-center gap-2 mb-2">
            <AppIcons.chat size={20} className="text-white"/>
            <p className="text-[15px] font-bold text-white">{tr('contactLineTitle')}</p>
          </div>
          <p className="text-[14px] text-white/90 leading-relaxed mb-1">{tr('contactLineBody')}</p>
          <p className="text-[13px] text-white/70 mb-4">{tr('contactLineResponseTime')}</p>
          <button onClick={()=>window.open('https://lin.ee/TeaJYTJ')}
            className="w-full py-3 rounded-xl text-[15px] font-semibold"
            style={{background:'white',color:'#06C755'}}>
            {tr('contactLineButton')}
          </button>
        </div>

        <div className="mt-4 bg-white rounded-2xl shadow-sm px-4 py-5">
          <p className="text-[14px] font-semibold text-gray-500 mb-2">{tr('contactEmailTitle')}</p>
          <p className="text-[13px] text-gray-400 leading-relaxed mb-4">{tr('contactEmailBody')}</p>
          <button onClick={()=>window.open('mailto:support.brainbox.jp@gmail.com')}
            className="w-full py-2.5 rounded-xl text-[14px] font-semibold text-gray-600 bg-gray-100">
            {tr('contactEmailButton')}
          </button>
        </div>
      </div>
    </div>
  );

  if(sub==='faq') return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      {subHeader(tr('rowFaqTitle'))}
      <div className="flex-1 overflow-y-auto px-4 pb-8">
        <div className="mt-4 bg-white rounded-2xl overflow-hidden shadow-sm">
          {[
            {q:tr('faqQ1'),a:tr('faqA1')},
            {q:tr('faqQ2'),a:tr('faqA2')},
            {q:tr('faqQ3'),a:tr('faqA3')},
            {q:tr('faqQ4'),a:tr('faqA4')},
            {q:tr('faqQ5'),a:tr('faqA5')},
            {q:tr('faqQ6'),a:tr('faqA6')},
          ].map(({q,a},i,arr)=>(
            <div key={i} className={i<arr.length-1?'border-b border-gray-100':''}>
              <div className="px-4 py-4">
                <p className="text-[15px] font-semibold text-gray-900 mb-1.5">Q. {q}</p>
                <p className="text-[14px] text-gray-500 leading-relaxed">A. {a}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  const catBasic = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.wake size={18}/>} iconBg="bg-gray-100" title={tr('rowWakeSleepTitle')} desc={tr('rowWakeSleepDesc')} onClick={()=>setSub('wakeSleep')}/>
      <SettingsRow icon={<AppIcons.repeat size={18}/>} iconBg="bg-gray-100" title={tr('rowRecurringTitle')} desc={tr('rowRecurringDesc')} onClick={()=>setSub('recurring')}/>
      <SettingsRow icon={<AppIcons.calendar size={18}/>} iconBg="bg-gray-100" title={tr('rowLifePatternsTitle')} desc={tr('rowLifePatternsDesc')} onClick={()=>setSub('lifePatterns')}/>
      <SettingsRow icon={<AppIcons.tag/>} iconBg="bg-gray-100" title={tr('rowTagsTitle')} desc={tr('rowTagsDesc')} onClick={()=>setSub('tags')}/>
      <SettingsRow icon={<AppIcons.caretRight/>} iconBg="bg-gray-100" title={tr('rowTabsTitle')} desc={tr('rowTabsDesc')} onClick={()=>setSub('tabs')}/>
      <SettingsRow icon={<AppIcons.pencil size={18}/>} iconBg="bg-gray-100" title={tr('rowBulkInputTitle')} desc={tr('rowBulkInputDesc')} onClick={()=>setSub('bulkInput')} isLast/>
    </div>
  );
  const catNotifications = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.bell/>} iconBg="bg-gray-100" title={tr('rowNotificationsTitle')} desc={tr('rowNotificationsDesc')} onClick={()=>setSub('notifications')}/>
      <SettingsRow icon={<AppIcons.shopping size={18}/>} iconBg="bg-gray-100" title={tr('rowShopNotifTitle')}
        desc={tr('rowShopNotifDesc')}
        onClick={()=>setSub('notifications-shop')}/>
      <SettingsRow icon={<AppIcons.postponed size={18}/>} iconBg="bg-gray-100" title={tr('rowLaterAlertTitle')}
        desc={tr('rowLaterAlertDesc')}
        onClick={()=>setSub('notifications-later')}/>
      <SettingsRow icon={<AppIcons.backpack size={18}/>} iconBg="bg-gray-100" title={tr('rowForgetAlertTitle')}
        desc={tr('rowForgetAlertDesc')}
        onClick={()=>setSub('forgetAlerts')} isLast/>
    </div>
  );
  const catGeneral = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.palette/>} iconBg="bg-gray-100" title={tr('rowDisplayTitle')} desc={tr('rowDisplayDesc')} onClick={()=>setSub('display')} isLast/>
    </div>
  );
  const catIntegration = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.link size={18}/>} iconBg="bg-gray-100" title={tr('rowAccountTitle')} desc={tr('rowAccountDesc')} onClick={()=>setSub('account')}/>
      <SettingsRow icon={<AppIcons.link size={18}/>} iconBg="bg-gray-100" title={tr('rowWebVersionTitle')} onClick={()=>window.open('https://getbrainbox.app','_blank')} isLast/>
    </div>
  );
  const catSubscription = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.star/>} iconBg="bg-gray-100" title={tr('rowProTitle')} desc={isPremium?tr('rowProActive'):tr('rowProPrice').replace('{price}',()=>priceString??'¥200')} onClick={()=>setSub('premium')} isLast/>
    </div>
  );
  const catInfo = (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.tag size={18}/>} iconBg="bg-gray-100" title={tr('rowPrivacyTitle')} onClick={()=>setSub('privacy')}/>
      <SettingsRow icon={<AppIcons.book size={18}/>} iconBg="bg-gray-100" title={tr('rowTermsTitle')} onClick={()=>setSub('terms')}/>
      <SettingsRow icon={<AppIcons.question size={18}/>} iconBg="bg-gray-100" title={tr('rowFaqTitle')} onClick={()=>setSub('support')}/>
      <SettingsRow icon={<AppIcons.mail size={18}/>} iconBg="bg-gray-100" title={tr('rowContactTitle')} onClick={()=>setSub('contact')}/>
      <button onClick={handleVersionTap} className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-gray-50">
        <div className="w-[30px] h-[30px] rounded-[8px] flex items-center justify-center shrink-0"
          style={{background:'color-mix(in srgb, var(--c-primary) 15%, white)', color:'var(--c-primary)'}}>
          <AppIcons.sparkle size={18}/>
        </div>
        <p className="flex-1 text-[15px] font-medium text-gray-900">{tr('rowAppVersionTitle')}</p>
        <span className="text-sm text-gray-400">{appVersion??'—'}</span>
      </button>
    </div>
  );
  const catDeveloper = devModeUnlocked ? (
    <div className="bg-white rounded-2xl overflow-hidden shadow-sm">
      <SettingsRow icon={<AppIcons.settings size={18}/>} iconBg="bg-gray-100" title={tr('rowDevModeTitle')} desc={tr('rowDevModeDesc')} onClick={()=>setSub('devMode')} isLast/>
    </div>
  ) : null;

  // PC版: 独立ページ＋左カテゴリナビ／右コンテンツの2カラムレイアウト
  if(isDesktop) {
    const settingsCats:{id:typeof activeSettingsCat;label:string;icon:React.ReactNode;content:React.ReactNode}[] = [
      {id:'basic',label:tr('sectionFeatures'),icon:<AppIcons.wake size={17}/>,content:catBasic},
      {id:'notifications',label:tr('sectionNotifications'),icon:<AppIcons.bell size={17}/>,content:catNotifications},
      {id:'general',label:tr('sectionGeneral'),icon:<AppIcons.palette size={17}/>,content:catGeneral},
      {id:'integration',label:tr('sectionIntegration'),icon:<AppIcons.link size={17}/>,content:catIntegration},
      {id:'subscription',label:tr('sectionSubscription'),icon:<AppIcons.star size={17}/>,content:catSubscription},
      {id:'info',label:tr('sectionInfo'),icon:<AppIcons.question size={17}/>,content:<div className="flex flex-col gap-6">{catInfo}{catDeveloper&&(<div><p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2">{tr('sectionDeveloper')}</p>{catDeveloper}</div>)}</div>},
    ];
    const active = settingsCats.find(c=>c.id===activeSettingsCat) ?? settingsCats[0];
    return (
      <div className="fixed inset-0 z-[80] bg-gray-50 flex flex-col">
        <div className="bg-white border-b border-gray-200 px-8 py-4 flex items-center shrink-0">
          <button onClick={onClose} className="flex items-center gap-1" style={{color:'var(--c-primary)'}}>
            <AppIcons.caretLeft size={20}/>
            <span className="text-[15px] font-medium">{tr('backButton')}</span>
          </button>
          <h1 className="flex-1 text-center text-[24px] font-bold text-gray-900">{tr('settingsTitle')}</h1>
          <div className="flex items-center justify-end" style={{width:'70px'}}>
            <button onClick={()=>setSub('announcements')} className="relative w-9 h-9 flex items-center justify-center text-gray-500">
              <AppIcons.bell size={26}/>
              {hasUnreadAnnouncements&&<span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-[var(--c-primary)]"/>}
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 flex justify-center">
          <div className="w-full flex" style={{maxWidth:'1000px'}}>
            <nav className="w-[200px] shrink-0 py-6 pr-4 overflow-y-auto">
              {settingsCats.map(c=>(
                <button key={c.id} onClick={()=>setActiveSettingsCat(c.id)}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl mb-0.5 text-left transition-colors"
                  style={c.id===activeSettingsCat?{background:'color-mix(in srgb, var(--c-primary) 14%, white)'}:undefined}>
                  <span style={{color:c.id===activeSettingsCat?'var(--c-primary)':'#9CA3AF'}}>{c.icon}</span>
                  <span className={`text-sm ${c.id===activeSettingsCat?'font-semibold text-gray-900':'font-medium text-gray-600'}`}>{c.label}</span>
                </button>
              ))}
            </nav>
            <div className="flex-1 min-w-0 py-6 pl-4 overflow-y-auto">
              {active.content}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-y-0 inset-x-0 z-[80] bg-[#F2F2F7] flex flex-col max-w-md mx-auto lg:max-w-none lg:w-full lg:[&>*:not(.fixed)]:max-w-[1000px] lg:[&>*:not(.fixed)]:mx-auto lg:[&>*:not(.fixed)]:w-full">
      <div className="bg-[#F2F2F7] px-4 pb-2 shrink-0 relative flex items-center justify-center" style={{paddingTop:'calc(1rem + env(safe-area-inset-top))'}}>

        <button onClick={onClose} className="absolute left-4 flex items-center" style={{color:'var(--c-primary)'}}>
          <AppIcons.caretLeft size={20}/>
        </button>
        <h1 className="text-[20px] font-bold text-gray-900">{tr('settingsTitle')}</h1>
        <button onClick={()=>setSub('announcements')} className="absolute right-4 flex items-center justify-center w-9 h-9 text-gray-500">
          <AppIcons.bell size={26}/>
          {hasUnreadAnnouncements&&<span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-[var(--c-primary)]"/>}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 pb-10">


        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionFeatures')}</p>
        {catBasic}

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionNotifications')}</p>
        {catNotifications}

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionGeneral')}</p>
        {catGeneral}

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionIntegration')}</p>
        {catIntegration}

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionSubscription')}</p>
        {catSubscription}

        <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionInfo')}</p>
        {catInfo}

        {catDeveloper&&(
          <>
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider px-1 mb-2 mt-6">{tr('sectionDeveloper')}</p>
            {catDeveloper}
          </>
        )}

      </div>
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────────────

// ── MorningCheckModal ─────────────────────────────────────────────────────────

function MorningCheckModal({tasks,selected,onToggle,onSelectAll,onAction,onSnooze,onClose}:{
  tasks:Task[];selected:Set<string>;onToggle:(id:string)=>void;onSelectAll:()=>void;
  onAction:(type:'done'|'later')=>void;onSnooze:(minutes:number)=>void;onClose:()=>void;
}){
  const {tr,language} = useI18n();
  const [sub,setSub]=useState<'main'|'snooze'|'closeConfirm'>('main');
  const [snoozeIdx,setSnoozeIdx]=useState(0);
  const snoozeScrollRef=useRef<HTMLDivElement>(null);
  const allSel=tasks.length>0&&tasks.every(t=>selected.has(t.id));
  const selCount=tasks.filter(t=>selected.has(t.id)).length;
  const ITEM_H=44;
  const SNOOZE_ITEMS=Array.from({length:20},(_,i)=>{
    const m=(i+1)*15,h=Math.floor(m/60),rem=m%60;
    const l=language==='ja'
      ?(h===0?`${m}分後`:rem===0?`${h}時間後`:`${h}時間${rem}分後`)
      :(h===0?tr('morningSnoozeMinutes').replace('{m}',()=>String(m)):rem===0?tr('morningSnoozeHours').replace('{h}',()=>String(h)):tr('morningSnoozeHoursMinutes').replace('{h}',()=>String(h)).replace('{m}',()=>String(rem)));
    return {m,l};
  });

  if(sub==='closeConfirm') return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/30 px-6">
      <div className="bg-white rounded-2xl w-full max-w-sm p-6 shadow-2xl">
        <p className="text-sm text-gray-700 mb-6">{tr('morningCloseConfirmBody')}</p>
        <div className="flex gap-3">
          <button onClick={()=>setSub('main')}
            className="flex-1 py-3 bg-gray-100 rounded-xl text-sm font-semibold text-gray-800 active:bg-gray-200">{tr('backButton')}</button>
          <button onClick={onClose}
            className="flex-1 py-3 rounded-xl text-sm font-semibold text-white active:opacity-80" style={{background:THEME.danger}}>{tr('closeButton')}</button>
        </div>
      </div>
    </div>
  );

  if(sub==='snooze') return (
    <div className="fixed inset-0 z-[150] flex items-end bg-black/30">
      <div className="w-full max-w-md mx-auto bg-white rounded-t-3xl shadow-2xl">
        <div className="pt-3 pb-1 flex justify-center">
          <div className="w-10 h-1 bg-gray-300 rounded-full"/>
        </div>
        <div className="px-5 pt-3 pb-2">
          <p className="text-[16px] font-bold text-gray-900">{tr('morningSnoozeQuestion')}</p>
        </div>
        <div className="relative" style={{height:ITEM_H*5}}>
          <div style={{
            position:'absolute',top:ITEM_H*2,left:0,right:0,height:ITEM_H,
            borderTop:'1px solid #E5E7EB',borderBottom:'1px solid #E5E7EB',
            pointerEvents:'none',zIndex:1,
          }}/>
          <div ref={snoozeScrollRef}
            style={{
              height:'100%',overflowY:'scroll',scrollSnapType:'y mandatory',
              WebkitOverflowScrolling:'touch',position:'relative',
            }}
            onScroll={e=>{
              const idx=Math.round(e.currentTarget.scrollTop/ITEM_H);
              setSnoozeIdx(Math.max(0,Math.min(SNOOZE_ITEMS.length-1,idx)));
            }}
          >
            <div style={{height:ITEM_H*2}}/>
            {SNOOZE_ITEMS.map(({m,l},i)=>(
              <div key={m} style={{
                height:ITEM_H,scrollSnapAlign:'center',display:'flex',
                alignItems:'center',justifyContent:'center',
                fontSize:i===snoozeIdx?'17px':'15px',
                fontWeight:i===snoozeIdx?700:400,
                color:i===snoozeIdx?'#1F1F1F':'#9CA3AF',
              }}>
                {l}
              </div>
            ))}
            <div style={{height:ITEM_H*2}}/>
          </div>
        </div>
        <div className="px-4 pt-3 pb-8 space-y-2">
          <button onClick={()=>onSnooze(SNOOZE_ITEMS[snoozeIdx].m)}
            className="w-full py-3.5 rounded-xl text-sm font-semibold text-white active:opacity-80"
            style={{background:THEME.primary}}>
            {tr('morningSnoozeConfirmButton')}
          </button>
          <button onClick={()=>setSub('main')}
            className="w-full py-2.5 text-sm text-gray-400 font-medium">{tr('backButton')}</button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[150] flex items-end bg-black/30">
      <div className="w-full max-w-md mx-auto bg-white rounded-t-3xl max-h-[80vh] flex flex-col shadow-2xl">
        <div className="pt-3 pb-1 flex justify-center shrink-0 relative">
          <div className="w-10 h-1 bg-gray-300 rounded-full"/>
          <button onClick={()=>setSub('closeConfirm')}
            className="absolute right-4 top-1.5 w-7 h-7 flex items-center justify-center text-gray-400 text-lg active:text-gray-600">×</button>
        </div>
        <div className="px-5 pt-2 pb-3 shrink-0">
          <p className="text-[17px] font-bold text-gray-900">{tr('morningTitle')}</p>
          <p className="text-sm text-gray-400 mt-1">{tr('morningRemainingCount').replace('{n}',()=>String(tasks.length))}</p>
        </div>
        <div className="flex-1 overflow-y-auto">
          <button className="w-full flex items-center gap-3 px-5 py-2.5 border-b border-gray-100" onClick={onSelectAll}>
            <div className="w-5 h-5 rounded border-2 flex items-center justify-center shrink-0"
              style={allSel?{background:THEME.primary,borderColor:THEME.primary}:{borderColor:'#D1D5DB'}}>
              {allSel&&<span className="text-white text-[10px] font-bold">✓</span>}
            </div>
            <span className="text-sm text-gray-500 font-medium">{tr('selectAllLabel')}</span>
          </button>
          {tasks.map(t=>{
            const isSel=selected.has(t.id);
            const Ic=getTaskIcon(t.icon??'');
            return (
              <button key={t.id} onClick={()=>onToggle(t.id)}
                className="w-full flex items-center gap-3 px-5 py-3 border-b border-gray-100"
                style={isSel?{background:'color-mix(in srgb, var(--c-primary) 10%, white)'}:{}}>
                <div className="w-5 h-5 rounded border-2 flex items-center justify-center shrink-0"
                  style={isSel?{background:THEME.primary,borderColor:THEME.primary}:{borderColor:'#D1D5DB'}}>
                  {isSel&&<span className="text-white text-[10px] font-bold">✓</span>}
                </div>
                <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{background:t.color||'#F3F4F6'}}>
                  <Ic size={15} className={t.color?'text-white':'text-gray-400'}/>
                </div>
                <div className="flex-1 text-left min-w-0">
                  <p className="text-sm font-semibold text-gray-800 truncate">{t.name}</p>
                  <p className="text-xs text-gray-400">{t.date.slice(5).replace('-','/')} {t.startTime}</p>
                </div>
              </button>
            );
          })}
        </div>
        <div className="px-4 pt-3 pb-6 shrink-0 border-t border-gray-100">
          <div className="grid grid-cols-2 gap-2 mb-2">
            <button disabled={selCount===0} onClick={()=>onAction('done')}
              className={`py-3 rounded-xl text-sm font-semibold ${selCount>0?'bg-gray-100 text-gray-800 active:bg-gray-200':'bg-gray-50 text-gray-300'}`}>
              {tr('markDoneButton')}
            </button>
            <button disabled={selCount===0} onClick={()=>onAction('later')}
              className={`py-3 rounded-xl text-sm font-semibold ${selCount>0?'text-white active:opacity-80':'bg-gray-50 text-gray-300'}`}
              style={selCount>0?{background:THEME.primary}:{}}>
              {tr('moveToLaterButton')}
            </button>
          </div>
          <button onClick={()=>setSub('snooze')}
            className="w-full py-2.5 text-sm text-gray-400 font-medium active:text-gray-600">
            {tr('checkLaterButton')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [tasks,setTasks]         = useState<Task[]>([]);
  const [settings,setSettings]   = useState<Settings>(DEFAULT_SETTINGS);
  const [shopItems,setShopItems] = useState<ShopItem[]>([]);
  const [globalTags,setGlobalTags] = useState<TagDef[]>([]);
  const [moveHistory,setMoveHistory] = useState<MoveHistory[]>([]);
  const [date,setDate]           = useState(todayStr());
  const [weekAnchor,setWeekAnchor] = useState(todayStr());
  const [modal,setModal]         = useState<{open:boolean;task:Task|null;prefillTime?:string;prefillCategory?:string;iconSheet?:boolean}>({open:false,task:null});
  // ウィジェットの「音声でタスク追加」ボタン（brainbox://addLaterVoice）経由で開いた時だけtrue。
  // TaskModalは開かず、専用のVoiceCapturePopupを表示する
  const [showVoicePopup,setShowVoicePopup] = useState(false);
  const [followUpViewTask,setFollowUpViewTask] = useState<Task|null>(null);
  const [activeCategory,setActiveCat] = useState<string|null>(null);
  const [tabFilter,setTabFilter]       = useState<string[]>([]);
  const [showTabFilter,setShowTabFilter] = useState(false);
  const [customTabs,setCustomTabs]   = useState<CustomTab[]>([]);
  const [editTabId,setEditTabId]     = useState<string|null>(null);
  const [editTabName,setEditTabName] = useState('');
  const [settingsOpen,setSOp]    = useState(false);
  const [settingsInitSub,setSettingsInitSub] = useState<string|undefined>(undefined);
  const [colorPickTarget,setColorPickTarget] = useState<'wake'|'sleep'|null>(null);
  const [calendarOpen,setCalOp]  = useState(false);
  const [searchOpen,setSearchOpen] = useState(false);
  const [statsOpen,setStatsOpen] = useState(false);
  const [showShortcutsHelp,setShowShortcutsHelp] = useState(false);
  // PC版右パネルに常設ドッキング表示するTaskModalを、保存のたびに作り直してリセットするためのkey
  const [dockedFormKey,setDockedFormKey] = useState(0);
  const [activeTab,setActiveTab] = useState<'later'|'shop'|null>(null);
  const [loaded,setLoaded]       = useState(false);
  // PCレイアウト判定（デスクトップ幅のブラウザ向け、1024px以上）。モバイル版の挙動は一切変えず、
  // isDesktop時だけ別のレイアウト分岐を通す
  const [isDesktop,setIsDesktop] = useState(false);
  useEffect(()=>{
    const check=()=>setIsDesktop(window.innerWidth>=1024);
    check();
    window.addEventListener('resize',check);
    return ()=>window.removeEventListener('resize',check);
  },[]);
  // PC版右パネル（あとでやる・買い物リスト）の開閉状態。中央タイムラインを広く使いたい時に畳める
  const [panelCollapsed,setPanelCollapsed] = useState(false);
  const [now,setNow]             = useState(nowStr());
  const [touchY,setTouchY]       = useState(0);
  const [dragTask,setDragTask]   = useState<Task|null>(null);
  const [dragPos,setDragPos]     = useState({x:0,y:0});
  const [dropTime,setDropTime]   = useState<string|null>(null);
  // 複数日表示（PC版）のカラム間ドラッグ&ドロップ用。単一日のTimeline/FreeTimeCardが使う
  // dragTask系（calcTime・trash/laterゾーン判定等が1日分のレイアウト前提）とは独立させてある
  const [mdDragTask,setMdDragTask]       = useState<Task|null>(null);
  const [mdDragPos,setMdDragPos]         = useState({x:0,y:0});
  const [mdDragOverDate,setMdDragOverDate] = useState<string|null>(null);
  // 複数日表示のドラッグ中、カーソルの縦位置から逆算した「このまま離したら何時に入るか」を
  // フローティングカードにリアルタイム表示するための値（mdDragPreviewTime）
  const [mdDragPreviewTime,setMdDragPreviewTime] = useState<string|null>(null);
  const mdDragTaskRef = useRef<Task|null>(null);
  useEffect(()=>{mdDragTaskRef.current=mdDragTask;},[mdDragTask]);
  // マウント時に一度だけ登録されるmdDrag用effect（下記）がtasks/settingsForDateの最新値を
  // stale closureなしで読むためのref（TaskModalのautoIconRef等と同じパターン）
  const tasksRef = useRef<Task[]>(tasks);
  useEffect(()=>{tasksRef.current=tasks;},[tasks]);
  const mainRef = useRef<HTMLElement|null>(null);
  useEffect(()=>{
    const el=mainRef.current;
    if(!el||!modal.open) return;
    const prevOverflow=el.style.overflowY;
    const prevTouch=el.style.touchAction;
    el.style.overflowY='hidden';
    el.style.touchAction='none';
    return ()=>{el.style.overflowY=prevOverflow;el.style.touchAction=prevTouch;};
  },[modal.open]);
  const mainSwX = useRef(0);
  const mainSwY = useRef(0);
  const weekSwX = useRef(0);
  const weekSwY = useRef(0);
  const yToTimeRef = useRef<((clientY:number)=>string)|null>(null);
  const layoutYRef = useRef<((min:number)=>number)|null>(null);
  const dragSettingInitY   = useRef<number>(0);
  const dragSettingInitMin = useRef<number>(0);
  // 繰り返しタスク編集時の「この予定のみ／すべての予定」確認。タスク編集画面を開く前ではなく、
  // 「完了」ボタンを押した時点で表示する（dataに編集後の内容を保持しておき、選択後に保存する）
  const [recConfirm,setRecConfirm] = useState<{task:Task;data:Omit<Task,'id'>}|null>(null);
  const [pendingDragMove,setPendingDragMove] = useState<{task:Task;time:string}|null>(null);
  const [pendingDragDelete,setPendingDragDelete] = useState<Task|null>(null);
  const [overTrash,setOverTrash]   = useState(false);
  const [overLater,setOverLater]   = useState(false);
  const [settingConfirm,setSettingConfirm] = useState<{type:'wake'|'sleep';newTime:string}|null>(null);
  const [timePickerTarget,setTimePickerTarget] = useState<'wake'|'sleep'|null>(null);
  const [timePickerValue,setTimePickerValue] = useState('');
  const [dayOverrides,setDayOverrides] = useState<Record<string,{wakeTime?:string;sleepTime?:string}>>({});
  const [morningTasks,setMorningTasks] = useState<Task[]|null>(null);
  const [morningSelected,setMorningSel] = useState<Set<string>>(new Set());
  const morningShownRef = useRef(false);
  const [shopNotifSettings,setShopNotifSettings] = useState<ShopNotifSetting[]>([]);
  const [shopLocations,setShopLocations] = useState<ShopLocation[]>([]);
  const [forgetAlerts,setForgetAlerts] = useState<ForgetAlert[]>([]);
  const [bulkHistory,setBulkHistory] = useState<BulkHistoryEntry[]>([]);
  const [lifePatterns,setLifePatterns] = useState<LifePattern[]>([]);
  const [patternOverrides,setPatternOverrides] = useState<Record<string,string>>({});
  const [cloudUser,setCloudUser] = useState<CloudUser|null>(null);
  const [migrationStatus,setMigrationStatus] = useState<'idle'|'syncing'|'done'|'error'>('idle');
  // お知らせ（新機能・アップデート告知）。ログイン不要の公開コレクションなのでcloudUserとは無関係に取得する
  const [announcements,setAnnouncements] = useState<CloudAnnouncement[]>([]);
  const [announcementsUnread,setAnnouncementsUnread] = useState(false);
  useEffect(()=>{
    if(!loaded) return;
    loadAnnouncements().then(list=>{
      setAnnouncements(list);
      if(list.length>0){
        initAnnouncementsSeenIfFirstRun(list[0].date);
        setAnnouncementsUnread(computeHasUnreadAnnouncements(list));
      }
    });
  },[loaded]);
  const markAnnouncementsRead = () => {
    if(announcements.length===0) return;
    markAnnouncementsSeen(announcements[0].date);
    setAnnouncementsUnread(false);
  };
  const [showTour,setShowTour] = useState(false);
  const [showWelcome,setShowWelcome] = useState(false);
  const [activeAnnouncement,setActiveAnnouncement] = useState<UpdateAnnouncementDef|null>(null);
  const [tourDragSignal,setTourDragSignal] = useState(0);
  const [tourTaskSavedSignal,setTourTaskSavedSignal] = useState(0);
  const [tourFocusNameSignal,setTourFocusNameSignal] = useState(0);
  // ProductTourのuseEffectがこのコールバックの参照をdepsに含んでいるため、インライン関数だと
  // 毎レンダーで参照が変わり「effect発火→setState→再レンダー→参照変化→再度effect発火」の
  // 無限ループになる不具合があった。useCallbackで参照を安定させて修正
  const onEnterLaterNameStep = useCallback(()=>setTourFocusNameSignal(n=>n+1),[]);
  const [tourFillTestNameSignal,setTourFillTestNameSignal] = useState(0);
  const [tourSampleTasks,setTourSampleTasks] = useState<Task[]>([]);
  const { tr, language } = useI18n();
  // プロダクトツアー中だけ表示するサンプルタスク。実データ（tasks/localStorage）には
  // 一切保存せず、表示用にfilteredTasksへ合成するだけなのでツアー終了時に消せば痕跡は残らない
  useEffect(()=>{
    if(!showTour){ setTourSampleTasks([]); return; }
    const today=todayStr();
    const names=language==='ja'?['牛乳を買う','クリーニングを受け取る','振込をする']:language==='ko'?['우유 사기','세탁물 찾기','계좌 이체하기']:language==='zh-TW'?['買牛奶','領取乾洗衣物','轉帳']:language==='es'?['Comprar leche','Recoger la tintorería','Hacer una transferencia']:language==='pt'?['Comprar leite','Retirar a lavanderia','Fazer uma transferência']:language==='vi'?['Mua sữa','Lấy đồ giặt ủi','Chuyển khoản']:language==='th'?['ซื้อนม','รับผ้าจากร้านซัก','โอนเงิน']:language==='id'?['Beli susu','Ambil cucian dari laundry','Transfer uang']:['Buy milk','Pick up dry cleaning','Make a bank transfer'];
    setTourSampleTasks(names.map((name,i)=>({
      id:`tour-sample-${i}`,name,startTime:null,duration:0,memo:'',icon:defaultIconKey(name),
      completed:false,date:today,isLater:true,recurrence:null,tags:[],notifications:[],subtasks:[],
    })));
  },[showTour,language]);
  const [showWakeSleepPrompt,setShowWakeSleepPrompt] = useState(false);
  const [wsPromptWake,setWsPromptWake] = useState('07:00');
  const [wsPromptSleep,setWsPromptSleep] = useState('23:00');
  // バックグラウンド位置情報（常に許可）をリクエストする全箇所（オンボーディング・
  // タスクの場所通知・買い物リストの場所通知・忘れ物防止アラート）共通の事前説明。
  // Google Playの「目立つ開示」要件対応——OSの許可ダイアログより前に、アプリ独自の
  // 画面で「アプリを閉じていても位置情報を取得すること」を明示してから許可を求める。
  // ensureGeofencePermission()を直接呼ばず、必ずこのrequestLocationWithDisclosure()
  // 経由にすること（戻り値の形・sourceの意味はensureGeofencePermissionと同じ）
  const [locationDisclosure,setLocationDisclosure] = useState<{source:string;resolve:(ok:boolean)=>void}|null>(null);
  const requestLocationWithDisclosure = useCallback((source:string):Promise<boolean> => {
    return new Promise(resolve=>{ setLocationDisclosure({source,resolve}); });
  },[]);
  const [appProPrompt,setAppProPrompt] = useState(false);
  const [featureUsage,setFeatureUsage] = useState<FeatureUsage|null>(null);
  const [recommendState,setRecommendState] = useState<Partial<Record<RecommendationId,RecommendationState>>>({});
  const [activeRecommendation,setActiveRecommendation] = useState<RecommendationId|null>(null);
  const featureUsageRef = useRef<FeatureUsage|null>(null);
  const recommendStateRef = useRef<Partial<Record<RecommendationId,RecommendationState>>>({});
  const recommendPickedRef = useRef(false);
  const { isPremium } = usePremium();

  useEffect(()=>{
    try{
      const t=localStorage.getItem(TASKS_KEY);
      const s=localStorage.getItem(SETTINGS_KEY);
      const sh=localStorage.getItem(SHOP_KEY);
      const tg=localStorage.getItem(TAGS_KEY);
      if(t){
        // tasksのJSON.parseだけ個別にtry/catchする（過去の不具合: 外側の1つのtry/catchに
        // 含めていたため、tasks側が何らかの理由で破損JSONになっていると例外がcatchに飛び、
        // settings/shop/tags等の他のキーまで読み込まれずloaded=trueになってしまっていた。
        // さらに致命的なのは、読み込み失敗時もtasks stateは初期値[]のままloaded=trueになり、
        // 直後の自動保存useEffectがTASKS_KEYを空配列で即座に上書きしてしまうこと——
        // 一時的な破損（容量不足での書き込み中断等）が「アプリを開いただけで全データ消失」
        // という不可逆な結果になる。壊れたJSONは別キーにバックアップしてから諦めることで、
        // 復旧の可能性を残す）
        try{
          const now=Date.now();
          const parsedTasks=(JSON.parse(t) as Task[]).map(tk=>({...tk,recurrence:tk.recurrence??null,customRec:tk.customRec,pinned:tk.pinned??false,tags:tk.tags??[],notifications:tk.notifications??[],incompleteReminder:tk.incompleteReminder??false,category:tk.category,postponedCount:tk.postponedCount??0,lastPostponedDate:tk.lastPostponedDate}));
          setTasks(parsedTasks.filter(tk=>!(tk.isLater&&tk.completed&&tk.completedAt&&now-new Date(tk.completedAt).getTime()>=7*24*60*60*1000)));
        }catch{
          try{ localStorage.setItem(TASKS_KEY+'-corrupt-backup',t); }catch{}
        }
      }
      if(s) setSettings(JSON.parse(s));
      if(sh){
        const parsed:ShopItem[]=JSON.parse(sh);
        const now=Date.now();
        const cleaned=parsed.filter(i=>!(i.checked&&i.purchasedAt&&now-new Date(i.purchasedAt).getTime()>=7*24*60*60*1000));
        setShopItems(cleaned);
      }
      if(tg){
        const parsed=JSON.parse(tg);
        if(Array.isArray(parsed)&&parsed.length>0&&typeof parsed[0]==='string'){
          setGlobalTags((parsed as string[]).map((name,i)=>({name,color:TAG_COLORS[i%TAG_COLORS.length].bg})));
        } else {
          setGlobalTags(parsed as TagDef[]);
        }
      }
      const mh=localStorage.getItem(HISTORY_KEY);
      if(mh) setMoveHistory(JSON.parse(mh) as MoveHistory[]);
      const ct=localStorage.getItem(CUSTOM_TABS_KEY);
      if(ct) setCustomTabs(JSON.parse(ct) as CustomTab[]);
      const ds=localStorage.getItem(DAY_SETTINGS_KEY);
      if(ds) setDayOverrides(JSON.parse(ds) as Record<string,{wakeTime?:string;sleepTime?:string}>);
      const sn=localStorage.getItem(SHOP_NOTIF_KEY);
      if(sn) setShopNotifSettings(JSON.parse(sn) as ShopNotifSetting[]);
      const sl=localStorage.getItem(SHOP_LOC_KEY);
      if(sl) setShopLocations(JSON.parse(sl) as ShopLocation[]);
      const fga=localStorage.getItem(FORGET_ALERTS_KEY);
      if(fga) setForgetAlerts(JSON.parse(fga) as ForgetAlert[]);
      const bh=localStorage.getItem(BULK_HIST_KEY);
      if(bh) setBulkHistory(JSON.parse(bh) as BulkHistoryEntry[]);
      const lp=localStorage.getItem(LIFE_PATTERNS_KEY);
      if(lp) setLifePatterns(JSON.parse(lp) as LifePattern[]);
      const po=localStorage.getItem(PATTERN_OVERRIDES_KEY);
      if(po) setPatternOverrides(JSON.parse(po) as Record<string,string>);
      const fu=localStorage.getItem(FEATURE_USAGE_KEY);
      setFeatureUsage(fu?JSON.parse(fu) as FeatureUsage:{installedAt:new Date().toISOString()});
      const rs=localStorage.getItem(RECOMMEND_STATE_KEY);
      if(rs) setRecommendState(JSON.parse(rs) as Partial<Record<RecommendationId,RecommendationState>>);
    }catch{}
    setLoaded(true);
    if(!localStorage.getItem(TOUR_COMPLETED_KEY)){
      // setTimeoutで遅延させると、loaded=trueになった直後からこのタイマーが発火するまでの間、
      // ウェルカム画面より先にタイムライン本体が一瞬見えてしまう不具合があった（初回起動時は
      // 裏に見せるべき既存のタイムラインが存在しないため、この一瞬の表示が特に目立つ）。
      // loadedと同じタイミングで即座にセットし、隙間なくウェルカム画面へ切り替える
      setShowWelcome(true);
    } else if(!localStorage.getItem(NOTIF_ASKED_KEY)){
      setTimeout(()=>maybeShowNotifPrompt(),800);
    } else if(!localStorage.getItem(WAKESLEEP_ASKED_KEY)){
      maybeShowWakeSleepPrompt();
    } else {
      // 既存ユーザー（TOUR_COMPLETED_KEY等のオンボーディング関連キーが全て揃っている＝新規インストール
      // ではない）がアップデート後に初めてアプリを開いた時だけ、未読の新機能お知らせを1件だけ出す
      const ann = nextUnseenAnnouncement();
      if(ann) setTimeout(()=>setActiveAnnouncement(ann),600);
    }
  },[]);

  useEffect(()=>{ if(loaded) localStorage.setItem(TASKS_KEY,JSON.stringify(tasks)); },[tasks,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings)); },[settings,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(SHOP_KEY,JSON.stringify(shopItems)); },[shopItems,loaded]);
  useEffect(()=>{
    if(!loaded) return;
    const today=todayStr();
    const nextTasks=tasks
      .filter(t=>!t.completed && !t.isLater && t.date===today && t.startTime && t.startTime>=now)
      .sort((a,b)=>(a.startTime! < b.startTime! ? -1 : 1))
      .slice(0,6)
      .map(t=>({id:t.id,name:t.name,time:t.startTime!,icon:t.icon||defaultIconKey(t.name)}));
    const shopList=shopItems.filter(s=>!s.checked).slice(0,10).map(s=>({id:s.id,name:s.name}));
    const laterList=tasks.filter(t=>t.isLater&&!t.completed).slice(0,7).map(t=>({id:t.id,name:t.name,icon:t.icon||defaultIconKey(t.name)}));
    const themeColor=THEMES.find(th=>th.id===(settings.theme??'mint'))?.color??'#94CFC8';
    updateWidgetData(nextTasks,shopList,laterList,themeColor,language);
    updateWatchThemeColor(themeColor);
  },[tasks,shopItems,now,loaded,settings.theme,language]);
  useEffect(()=>{
    if(!loaded) return;
    const applyPending=async()=>{
      const {completedTaskIds,purchasedShopItemIds}=await getPendingWidgetActions();
      if(completedTaskIds.length>0){
        setTasks(prev=>prev.map(t=>completedTaskIds.includes(t.id)?{...t,completed:true}:t));
      }
      if(purchasedShopItemIds.length>0){
        setShopItems(prev=>prev.map(s=>purchasedShopItemIds.includes(s.id)?{...s,checked:true,purchasedAt:new Date().toISOString()}:s));
      }
      const {shouldOpenShop,shouldOpenLater,notificationOpened}=await getPendingGeofenceAction();
      if(shouldOpenShop) setActiveTab('shop');
      if(shouldOpenLater) setActiveTab('later');
      if(notificationOpened) logAnalyticsEvent('notification_opened');
      // バックグラウンド中に場所到着で発火したタスクIDはアナリティクス計測のみに使う。
      // あとでやるタスクは1日1回を上限に毎日発火し続け、時間指定タスクはその日だけ発火する
      // 仕様のため、1回発火しただけでlocationNotifyを無効化することはしない
      const firedIds=await getFiredTaskLocationIds();
      if(firedIds.length>0){
        // 「あとでやる」タスクの場所通知は到着時（didEnterRegion）にfiredフラグが立つため、
        // タップの有無に関わらず実際に発火したタイミングを正確に計測できる
        firedIds.forEach(()=>logAnalyticsEvent('location_reminder_triggered',{type:'task'}));
      }
      // Apple Watch版から音声で追加された「あとでやる」タスク。addVoiceLaterTask相当だが、
      // このuseEffectはdeps=[loaded]のため`date`を直接参照するとstale closureになる
      // （TaskModalのautoIconRefと同じ罠）。ここでは`date`に依存せずtodayStr()を使うことで回避する
      const watchTexts=await getPendingWatchTasks();
      if(watchTexts.length>0){
        setTasks(prev=>[
          ...watchTexts.map(text=>({
            id:uid(),name:text,startTime:null,duration:0,memo:'',icon:defaultIconKey(text),
            completed:false,date:todayStr(),isLater:true,
          } as Task)),
          ...prev,
        ]);
        watchTexts.forEach(()=>{ logAnalyticsEvent('task_created',{mode:'later'}); logAnalyticsEvent('later_task_created'); });
      }
    };
    applyPending();
    // 繰り返しタスクの自動延長（しばらくアプリを開かず生成済みインスタンスが尽きていた場合の救済）。
    // 起動時・フォアグラウンド復帰時の両方でチェックする
    setTasks(prev=>extendRecurringSeriesIfNeeded(prev));
    const onVisible=()=>{
      if(document.visibilityState==='visible'){
        applyPending();
        setTasks(prev=>extendRecurringSeriesIfNeeded(prev));
      }
    };
    document.addEventListener('visibilitychange',onVisible);
    return ()=>document.removeEventListener('visibilitychange',onVisible);
  },[loaded]);
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    // iOS実機で、入力欄タップ時に表示される「↑↓✓」の入力補助ツールバー
    // （WKWebViewのUITextInputAssistantItem由来、ネイティブ標準機能）を消す。
    // capacitor.config.jsのKeyboard.hideFormAccessoryBar設定（@capacitor/keyboard）は
    // プラグインのload()時に一度だけ効くはずだが、実機で消えないケースが報告されたため、
    // 念のためJS側からも明示的にsetAccessoryBarVisible(false)を呼ぶ（config頼みだけに
    // せず、プラグイン自体が正しくネイティブ側にリンクされているかの確認にもなる——
    // プラグインが未リンクならこの呼び出し自体が失敗しcatchに入るはずなので、
    // Safari Web Inspectorのコンソールでエラーが出ていないか確認すること）
    import('@capacitor/keyboard').then(({Keyboard})=>{
      Keyboard.setAccessoryBarVisible({isVisible:false}).catch(()=>{});
    }).catch(()=>{});
  },[loaded]);
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    // アプリ起動時に一度だけ登録する共有キーボード高さトラッカー（モジュール
    // スコープのsharedKeyboardHeight/keyboardHeightListeners参照）。TaskModalが
    // 開くたびに個別にリスナー登録すると、オートフォーカスでキーボードが即座に
    // 開く場合に最初のイベントを取りこぼす競合があったため、この1回限りの
    // 登録に一本化した
    let cancelled=false;
    import('@capacitor/keyboard').then(({Keyboard})=>{
      if(cancelled) return;
      Keyboard.addListener('keyboardWillShow',(info)=>setSharedKeyboardHeight(info.keyboardHeight));
      Keyboard.addListener('keyboardWillHide',()=>setSharedKeyboardHeight(0));
    }).catch(()=>{});
    return ()=>{ cancelled=true; };
  },[loaded]);
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    // ウィジェットの「あとでやるを追加」/「音声でタスク追加」ボタン（brainbox://addLater・
    // brainbox://addLaterVoice というLink）からアプリが開かれた時の導線。addLaterの方は
    // 通常通りあとでやるタブ＋新規作成モーダルを開く。addLaterVoiceの方はTaskModal自体は開かず
    // VoiceCapturePopupを表示する（録音→保存までポップアップだけで完結させる設計）
    const handleUrl=(url:string)=>{
      if(url.includes('addLaterVoice')){ setActiveTab('later'); setShowVoicePopup(true); }
      else if(url.includes('addLater')){ setActiveTab('later'); openAdd(); }
    };
    // 過去の不具合: ロック画面ウィジェット（未起動状態からの起動になりやすい）からタップ
    // すると、appUrlOpenイベントがこのuseEffectのリスナー登録より先に発火して取りこぼされ、
    // アプリが開くだけで音声入力画面にならない不具合があった（ホーム画面ウィジェットは既に
    // アプリがバックグラウンドで動いていることが多く、この競合が起きにくかったため気づかれ
    // にくかった）。Capacitorはリスナー未登録時に発火したappUrlOpenイベントを後から再配信
    // しないため、getLaunchUrl()で起動時のURLを明示的に取得し、ライブイベントと合わせて
    // 処理することで取りこぼしを防ぐ
    CapApp.getLaunchUrl().then(res=>{ if(res?.url) handleUrl(res.url); });
    const handle=CapApp.addListener('appUrlOpen',data=>handleUrl(data.url));
    return ()=>{ handle.then(h=>h.remove()); };
  },[loaded]);
  useEffect(()=>{
    if(!loaded) return;
    const hours=settings.appInactivityHours??6;
    if(hours<=0){ cancelInactivityReminder(); return; }
    const onVisibilityChange=()=>{
      if(document.visibilityState==='hidden'){
        if(settings.notificationsEnabled??true){
          // 就寝中に設定時間が経過してしまう場合、起床時刻ちょうどに即通知するのではなく、
          // 起床時刻を起点として改めて設定時間分カウントし直す（就寝中はカウントが止まるイメージ）。
          // 過去の不具合: 以前は最初の1回（i=0）だけadjustFireForSleepで就寝回避し、以降の再通知
          // （STALE_REPEAT_HOURSごと）はそこからの固定間隔で予約するだけだったため、「しばらく開いて
          // いない」場合に再通知が積み重なると必ずどこかの回が次の就寝時間帯に入り込み、睡眠中に
          // プッシュが届いてしまっていた（laterReminderHours側のsyncLaterStaleAlertsは毎回再調整して
          // おり対称性が崩れていた）。各回それぞれadjustFireForSleepで就寝回避するよう修正し、
          // 就寝回避で複数回が同じ時刻に重なった場合は重複登録しないようにする
          const nowMs=Date.now();
          const rawBaseMs=nowMs+hours*3600*1000;
          const hoursList:number[]=[];
          let lastFireMs=-1;
          for(let i=0;i<STALE_MAX_REPEATS;i++){
            const rawFireMs=rawBaseMs+i*STALE_REPEAT_HOURS*3600000;
            const fireMs=adjustFireForSleep(rawFireMs,hours,settings.wakeTime,settings.sleepTime);
            if(fireMs===lastFireMs) continue;
            lastFireMs=fireMs;
            hoursList.push((fireMs-nowMs)/3600000);
          }
          scheduleInactivityReminder(hoursList,tr('inactivityNotifTitle'),tr('inactivityNotifBody'));
        }
      } else {
        cancelInactivityReminder();
      }
    };
    document.addEventListener('visibilitychange',onVisibilityChange);
    return ()=>document.removeEventListener('visibilitychange',onVisibilityChange);
  },[loaded,settings.appInactivityHours,settings.notificationsEnabled,settings.wakeTime,settings.sleepTime,language]);
  useEffect(()=>{ if(loaded) localStorage.setItem(TAGS_KEY,JSON.stringify(globalTags)); },[globalTags,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(HISTORY_KEY,JSON.stringify(moveHistory)); },[moveHistory,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(CUSTOM_TABS_KEY,JSON.stringify(customTabs)); },[customTabs,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(SHOP_NOTIF_KEY,JSON.stringify(shopNotifSettings)); },[shopNotifSettings,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(SHOP_LOC_KEY,JSON.stringify(shopLocations)); },[shopLocations,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(FORGET_ALERTS_KEY,JSON.stringify(forgetAlerts)); },[forgetAlerts,loaded]);
  useEffect(()=>{
    if(!loaded) return;
    const activeTaskLocCount=tasks.filter(t=>!t.completed&&t.locationNotify&&t.location).length;
    const enabledForgetCount=forgetAlerts.filter(a=>a.enabled).length;
    const budget=Math.max(0,MAX_MONITORED_REGIONS-activeTaskLocCount-enabledForgetCount);
    const shopLocs=shopLocations.filter(l=>l.enabled).slice(0,budget);
    const unpurchased=shopItems.filter(i=>!i.checked).map(i=>i.name);
    setShopGeofences(shopLocs.map(l=>({id:l.id,name:l.name,lat:l.lat,lng:l.lng,radius:l.radius})),unpurchased);
  },[shopLocations,tasks,forgetAlerts,shopItems,loaded]);
  // 「あとでやる」タスクの場所通知。タイムラインにドロップされて時間指定タスクになっても
  // （isLaterがfalseになっても）locationNotifyは維持され続けるので isLater では絞り込まない
  // （時間指定になった後は date を渡し、その日だけ発火する挙動にネイティブ側で切り替わる）。
  // 完了・削除したタスクは tasks から外れる（または completed になる）ことで自動的に解除される
  useEffect(()=>{
    if(!loaded) return;
    const enabledShopCount=shopLocations.filter(l=>l.enabled).length;
    const enabledForgetCount=forgetAlerts.filter(a=>a.enabled).length;
    const budget=Math.max(0,MAX_MONITORED_REGIONS-enabledShopCount-enabledForgetCount);
    const locTasks=tasks.filter(t=>!t.completed&&t.locationNotify&&t.location).slice(0,budget);
    setTaskLocationGeofences(locTasks.map(t=>({id:t.id,name:t.name,lat:t.location!.lat,lng:t.location!.lng,radius:TASK_LOCATION_RADIUS_M,date:t.isLater?undefined:t.date})));
  },[tasks,shopLocations,forgetAlerts,loaded]);
  // 忘れ物防止アラート（PRO機能）。「あとでやる」とは独立した機能。買い物リストの場所通知・
  // タスクの場所通知と同じCLLocationManagerの監視上限（20件）を共有するため予算を分け合う
  useEffect(()=>{
    if(!loaded) return;
    const enabledShopCount=shopLocations.filter(l=>l.enabled).length;
    const activeTaskLocCount=tasks.filter(t=>!t.completed&&t.locationNotify&&t.location).length;
    const budget=Math.max(0,MAX_MONITORED_REGIONS-enabledShopCount-activeTaskLocCount);
    const alerts=forgetAlerts.filter(a=>a.enabled).slice(0,budget);
    setForgetAlertGeofences(alerts.map(a=>({
      id:a.id,name:a.name,lat:a.location.lat,lng:a.location.lng,radius:a.radius??TASK_LOCATION_RADIUS_M,
      trigger:a.trigger??'exit',weekdays:a.weekdays,timeStart:a.timeStart||'',timeEnd:a.timeEnd||'',items:a.items,
    })));
  },[forgetAlerts,shopLocations,tasks,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(DAY_SETTINGS_KEY,JSON.stringify(dayOverrides)); },[dayOverrides,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(BULK_HIST_KEY,JSON.stringify(bulkHistory)); },[bulkHistory,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(LIFE_PATTERNS_KEY,JSON.stringify(lifePatterns)); },[lifePatterns,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(PATTERN_OVERRIDES_KEY,JSON.stringify(patternOverrides)); },[patternOverrides,loaded]);
  useEffect(()=>{ if(loaded&&featureUsage) localStorage.setItem(FEATURE_USAGE_KEY,JSON.stringify(featureUsage)); },[featureUsage,loaded]);
  useEffect(()=>{ if(loaded) localStorage.setItem(RECOMMEND_STATE_KEY,JSON.stringify(recommendState)); },[recommendState,loaded]);
  useEffect(()=>{ featureUsageRef.current=featureUsage; },[featureUsage]);
  useEffect(()=>{ recommendStateRef.current=recommendState; },[recommendState]);
  // 未使用の機能を検知して featureUsage に記録する（一度記録したら上書きしない）
  useEffect(()=>{
    if(!loaded||!featureUsage) return;
    const nowIso=new Date().toISOString();
    setFeatureUsage(prev=>{
      if(!prev) return prev;
      let changed=false;
      const next={...prev};
      if(!next.shoppingListUsedAt&&shopItems.length>0){ next.shoppingListUsedAt=nowIso; changed=true; }
      if(!next.locationReminderUsedAt&&shopLocations.length>0){ next.locationReminderUsedAt=nowIso; changed=true; }
      if(!next.repeatTaskUsedAt&&tasks.some(t=>t.recurrence)){ next.repeatTaskUsedAt=nowIso; changed=true; }
      return changed?next:prev;
    });
  },[loaded,featureUsage,shopItems,shopLocations,tasks]);
  useEffect(()=>{ const iv=setInterval(()=>setNow(nowStr()),60000); return ()=>clearInterval(iv); },[]);
  useEffect(()=>{
    const t=THEMES.find(th=>th.id===(settings.theme??'mint'));
    const hex=t?.color??'#94CFC8';
    document.documentElement.style.setProperty('--c-primary',hex);
    const r=parseInt(hex.slice(1,3),16),g=parseInt(hex.slice(3,5),16),b=parseInt(hex.slice(5,7),16);
    document.documentElement.style.setProperty('--c-primary-dark',`rgb(${Math.round(r*0.82)},${Math.round(g*0.82)},${Math.round(b*0.82)})`);
  },[settings.theme]);
  // 文字サイズ設定。アイコン・余白・カード幅などレイアウトは変えず「文字だけ」大きくしたいという
  // 要望のため、CSSのzoom（画面全体を一括拡大）は不採用にした（アイコンやパディングまで拡大される）。
  // 倍率（*1.3等）だと8px前後の小さいラベル類がほとんど変化せず拡大した実感が薄いため、
  // 全サイズに同じpx数を加減算する方式にしている（globals.cssの--text-delta）
  useEffect(()=>{
    const delta=FONT_SIZE_ICON_DELTA[settings.fontSize??'standard'];
    document.documentElement.style.setProperty('--text-delta',`${delta}px`);
  },[settings.fontSize]);

  // ログイン直後のクラウド移行に使うローカルデータのスナップショット。
  // onCloudAuthChangeのコールバックはマウント時に1回だけ登録されるクロージャのため、
  // tasks等のstateを直接参照するとstale closureになる（TaskModalのautoIconRefと同じ罠）。
  // 毎レンダーで最新値を書き込むrefを経由することで、ログインがどのタイミングで
  // 発生しても常に最新のローカルデータを移行できるようにする
  const migrationDataRef=useRef<LocalDataForMigration>({
    tasks:[],shopItems:[],globalTags:[],customTabs:[],moveHistory:[],bulkHistory:[],
    shopNotifSettings:[],shopLocations:[],forgetAlerts:[],lifePatterns:[],
    dayOverrides:{},patternOverrides:{},settings:{},
  });
  useEffect(()=>{
    migrationDataRef.current={
      tasks,shopItems,globalTags,customTabs,moveHistory,bulkHistory,
      shopNotifSettings,shopLocations,forgetAlerts,lifePatterns,
      dayOverrides,patternOverrides,settings,
    };
  });

  // この端末がまだクラウドに一度も移行していない場合のみ実行する（hasMigratedThisDeviceは
  // 端末ローカルのフラグ。同じアカウントの別端末が既に移行済みでもこの端末は独立して実行する
  // ——PCとスマホを別々に無料版として使っていた場合に両方のデータを安全に統合するため）
  const runMigrationIfNeeded=async(uid:string):Promise<void>=>{
    if(hasMigratedThisDevice()) return;
    setMigrationStatus('syncing');
    const ok=await migrateLocalDataToCloud(uid,migrationDataRef.current);
    setMigrationStatus(ok?'done':'error');
  };

  const handleGoogleSignIn=async():Promise<void>=>{
    const u=await signInWithGoogle();
    if(u){ setCloudUser(u); await runMigrationIfNeeded(u.uid); }
  };

  const handleAppleSignIn=async():Promise<void>=>{
    const u=await signInWithApple();
    if(u){ setCloudUser(u); await runMigrationIfNeeded(u.uid); }
  };

  const handleSignOut=async():Promise<void>=>{
    await signOutCloud();
    setCloudUser(null);
    setMigrationStatus('idle');
  };

  // Googleログイン等でアカウント作成できるアプリに対するストアポリシー対応
  // （アプリ内からアカウント＋関連データを削除できる手段が必須）。deleteAccountAndData()が
  // 'requires-recent-login'を返した場合（最後のログインから時間が経っている）、
  // Googleの再ログインで最近のサインイン状態に更新してからもう一度削除を試みる。
  // Apple経由でログインしたユーザーの再認証は現状未対応（アカウント画面のApple
  // ログインボタン自体をfalse&&で無効化済みのため実質発生しない）
  const handleDeleteAccount=async():Promise<boolean>=>{
    let result=await deleteAccountAndData();
    if(result==='requires-recent-login'){
      const u=await signInWithGoogle();
      if(!u) return false;
      result=await deleteAccountAndData();
    }
    if(result==='ok'){ setCloudUser(null); setMigrationStatus('idle'); return true; }
    return false;
  };

  // アプリ起動時、Firebaseが保持しているログインセッションを復元する。
  // signInWithRedirect経由でログインした場合（ポップアップがブロックされる環境向けの
  // フォールバック）はconsumeRedirectResultでその結果も拾う
  useEffect(()=>{
    let unsub:(()=>void)|null=null;
    (async()=>{
      const redirectUser=await consumeRedirectResult();
      if(redirectUser){ setCloudUser(redirectUser); await runMigrationIfNeeded(redirectUser.uid); }
      unsub=await onCloudAuthChange(async(u)=>{
        setCloudUser(u);
        if(u) await runMigrationIfNeeded(u.uid);
      });
    })();
    return ()=>{ unsub?.(); };
  },[]);

  // ── 複数端末のリアルタイム同期（Phase B、現時点ではtasksのみ対応） ──────────────
  // PRO限定機能（無料なのはログイン＋初回バックアップ＝migrateLocalDataToCloudまで）。
  // Firestoreの継続的な読み書きコストが発生するのはこのリアルタイム同期部分のため、
  // isPremiumをguardに含めてある。新しいコレクションの同期を追加する時も同様にすること
  // 前回push時点でFirestoreに存在すると分かっているtaskId集合。ローカル削除をクラウド側にも
  // 反映するための差分計算に使う（pushIdCollectionDiffのprevIds）。pull側（onSnapshot）で
  // リモートの変更をローカルへマージした時も、その時点のidでここを更新しておく
  const cloudTaskIdsRef=useRef<Set<string>|null>(null);
  // pull（他端末からの変更の取り込み）でtasksを更新した直後は、その変更をそのままpushし
  // 返すと無駄な書き込み＋pushの確定イベントがpullを再び起動する往復が起きるため、
  // 次の1回だけpushをスキップする
  const skipNextTaskPushRef=useRef(false);

  // Push: ログイン中、tasksが変わるたびクラウドへ反映する（1.5秒デバウンスでまとめて送る）
  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextTaskPushRef.current){ skipNextTaskPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudTaskIdsRef.current ?? new Set(tasks.map(t=>t.id));
      pushIdCollectionDiff(cloudUser.uid,'tasks',tasks,prevIds).then(newIds=>{
        if(newIds) cloudTaskIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tasks,cloudUser?.uid,isPremium]);

  // Pull: ログイン中は他端末からの変更をリアルタイムで取り込む
  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<Task>(cloudUser.uid,'tasks',(added,modified,removedIds)=>{
      skipNextTaskPushRef.current=true;
      setTasks(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(t=>[t.id,t]));
        for(const t of [...added,...modified]) byId.set(t.id,t);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudTaskIdsRef.current=new Set(merged.map(t=>t.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudTaskIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasksと全く同じpush/pullパターンをshopItemsにも適用する（2つ目の対象コレクション）
  const cloudShopItemIdsRef=useRef<Set<string>|null>(null);
  const skipNextShopItemPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextShopItemPushRef.current){ skipNextShopItemPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudShopItemIdsRef.current ?? new Set(shopItems.map(s=>s.id));
      pushIdCollectionDiff(cloudUser.uid,'shopItems',shopItems,prevIds).then(newIds=>{
        if(newIds) cloudShopItemIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[shopItems,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<ShopItem>(cloudUser.uid,'shopItems',(added,modified,removedIds)=>{
      skipNextShopItemPushRef.current=true;
      setShopItems(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(s=>[s.id,s]));
        for(const s of [...added,...modified]) byId.set(s.id,s);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudShopItemIdsRef.current=new Set(merged.map(s=>s.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudShopItemIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItemsと全く同じpush/pullパターンをcustomTabsにも適用する（3つ目の対象コレクション）
  const cloudCustomTabIdsRef=useRef<Set<string>|null>(null);
  const skipNextCustomTabPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextCustomTabPushRef.current){ skipNextCustomTabPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudCustomTabIdsRef.current ?? new Set(customTabs.map(c=>c.id));
      pushIdCollectionDiff(cloudUser.uid,'customTabs',customTabs,prevIds).then(newIds=>{
        if(newIds) cloudCustomTabIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[customTabs,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<CustomTab>(cloudUser.uid,'customTabs',(added,modified,removedIds)=>{
      skipNextCustomTabPushRef.current=true;
      setCustomTabs(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(c=>[c.id,c]));
        for(const c of [...added,...modified]) byId.set(c.id,c);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudCustomTabIdsRef.current=new Set(merged.map(c=>c.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudCustomTabIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tags（globalTags）はidを持たずnameがキーのため、pushIdCollectionDiff/subscribeIdCollection
  // （T extends {id:string}が必須）を呼ぶ箇所でだけid:nameを合成する。ドキュメントIDがname
  // そのものなので、タグ名を変更すると旧名のdeleteと新名のcreateが自動的に発生する（prevIds差分の仕組みが
  // そのまま効く）
  type CloudTagDef = TagDef & { id: string };
  const cloudTagIdsRef=useRef<Set<string>|null>(null);
  const skipNextTagPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextTagPushRef.current){ skipNextTagPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const withId:CloudTagDef[]=globalTags.map(t=>({...t,id:t.name}));
      const prevIds=cloudTagIdsRef.current ?? new Set(globalTags.map(t=>t.name));
      pushIdCollectionDiff(cloudUser.uid,'tags',withId,prevIds).then(newIds=>{
        if(newIds) cloudTagIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[globalTags,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<CloudTagDef>(cloudUser.uid,'tags',(added,modified,removedIds)=>{
      skipNextTagPushRef.current=true;
      setGlobalTags(prev=>{
        const removedSet=new Set(removedIds);
        const byName=new Map<string,CloudTagDef>(prev.map(t=>[t.name,{...t,id:t.name}]));
        for(const t of [...added,...modified]) byName.set(t.name,t);
        for(const name of removedSet) byName.delete(name);
        cloudTagIdsRef.current=new Set(byName.keys());
        return [...byName.values()].map(({name,color})=>({name,color}));
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudTagIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabsと全く同じpush/pullパターンをshopNotifSettingsにも適用する（5つ目の対象コレクション）
  const cloudShopNotifIdsRef=useRef<Set<string>|null>(null);
  const skipNextShopNotifPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextShopNotifPushRef.current){ skipNextShopNotifPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudShopNotifIdsRef.current ?? new Set(shopNotifSettings.map(s=>s.id));
      pushIdCollectionDiff(cloudUser.uid,'shopNotifSettings',shopNotifSettings,prevIds).then(newIds=>{
        if(newIds) cloudShopNotifIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[shopNotifSettings,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<ShopNotifSetting>(cloudUser.uid,'shopNotifSettings',(added,modified,removedIds)=>{
      skipNextShopNotifPushRef.current=true;
      setShopNotifSettings(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(s=>[s.id,s]));
        for(const s of [...added,...modified]) byId.set(s.id,s);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudShopNotifIdsRef.current=new Set(merged.map(s=>s.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudShopNotifIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabs/shopNotifSettingsと全く同じpush/pullパターンをshopLocationsにも適用する（6つ目の対象コレクション）
  const cloudShopLocIdsRef=useRef<Set<string>|null>(null);
  const skipNextShopLocPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextShopLocPushRef.current){ skipNextShopLocPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudShopLocIdsRef.current ?? new Set(shopLocations.map(s=>s.id));
      pushIdCollectionDiff(cloudUser.uid,'shopLocations',shopLocations,prevIds).then(newIds=>{
        if(newIds) cloudShopLocIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[shopLocations,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<ShopLocation>(cloudUser.uid,'shopLocations',(added,modified,removedIds)=>{
      skipNextShopLocPushRef.current=true;
      setShopLocations(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(s=>[s.id,s]));
        for(const s of [...added,...modified]) byId.set(s.id,s);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudShopLocIdsRef.current=new Set(merged.map(s=>s.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudShopLocIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabs/shopNotifSettings/shopLocationsと全く同じpush/pullパターンをforgetAlertsにも適用する（7つ目の対象コレクション）
  const cloudForgetAlertIdsRef=useRef<Set<string>|null>(null);
  const skipNextForgetAlertPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextForgetAlertPushRef.current){ skipNextForgetAlertPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudForgetAlertIdsRef.current ?? new Set(forgetAlerts.map(a=>a.id));
      pushIdCollectionDiff(cloudUser.uid,'forgetAlerts',forgetAlerts,prevIds).then(newIds=>{
        if(newIds) cloudForgetAlertIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[forgetAlerts,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<ForgetAlert>(cloudUser.uid,'forgetAlerts',(added,modified,removedIds)=>{
      skipNextForgetAlertPushRef.current=true;
      setForgetAlerts(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(a=>[a.id,a]));
        for(const a of [...added,...modified]) byId.set(a.id,a);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudForgetAlertIdsRef.current=new Set(merged.map(a=>a.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudForgetAlertIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabs/shopNotifSettings/shopLocations/forgetAlertsと全く同じpush/pullパターンをlifePatternsにも適用する（8つ目の対象コレクション）
  const cloudLifePatternIdsRef=useRef<Set<string>|null>(null);
  const skipNextLifePatternPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextLifePatternPushRef.current){ skipNextLifePatternPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudLifePatternIdsRef.current ?? new Set(lifePatterns.map(p=>p.id));
      pushIdCollectionDiff(cloudUser.uid,'lifePatterns',lifePatterns,prevIds).then(newIds=>{
        if(newIds) cloudLifePatternIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[lifePatterns,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<LifePattern>(cloudUser.uid,'lifePatterns',(added,modified,removedIds)=>{
      skipNextLifePatternPushRef.current=true;
      setLifePatterns(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(p=>[p.id,p]));
        for(const p of [...added,...modified]) byId.set(p.id,p);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudLifePatternIdsRef.current=new Set(merged.map(p=>p.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudLifePatternIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabs/shopNotifSettings/shopLocations/forgetAlerts/lifePatternsと全く同じpush/pullパターンをmoveHistoryにも適用する（9つ目の対象コレクション）
  const cloudMoveHistoryIdsRef=useRef<Set<string>|null>(null);
  const skipNextMoveHistoryPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextMoveHistoryPushRef.current){ skipNextMoveHistoryPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudMoveHistoryIdsRef.current ?? new Set(moveHistory.map(h=>h.id));
      pushIdCollectionDiff(cloudUser.uid,'moveHistory',moveHistory,prevIds).then(newIds=>{
        if(newIds) cloudMoveHistoryIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[moveHistory,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<MoveHistory>(cloudUser.uid,'moveHistory',(added,modified,removedIds)=>{
      skipNextMoveHistoryPushRef.current=true;
      setMoveHistory(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(h=>[h.id,h]));
        for(const h of [...added,...modified]) byId.set(h.id,h);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudMoveHistoryIdsRef.current=new Set(merged.map(h=>h.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudMoveHistoryIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // tasks/shopItems/customTabs/shopNotifSettings/shopLocations/forgetAlerts/lifePatterns/moveHistoryと全く同じpush/pullパターンをbulkHistoryにも適用する（10つ目の対象コレクション）
  const cloudBulkHistoryIdsRef=useRef<Set<string>|null>(null);
  const skipNextBulkHistoryPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextBulkHistoryPushRef.current){ skipNextBulkHistoryPushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const prevIds=cloudBulkHistoryIdsRef.current ?? new Set(bulkHistory.map(h=>h.id));
      pushIdCollectionDiff(cloudUser.uid,'bulkHistory',bulkHistory,prevIds).then(newIds=>{
        if(newIds) cloudBulkHistoryIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[bulkHistory,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<BulkHistoryEntry>(cloudUser.uid,'bulkHistory',(added,modified,removedIds)=>{
      skipNextBulkHistoryPushRef.current=true;
      setBulkHistory(prev=>{
        const removedSet=new Set(removedIds);
        const byId=new Map(prev.map(h=>[h.id,h]));
        for(const h of [...added,...modified]) byId.set(h.id,h);
        for(const id of removedSet) byId.delete(id);
        const merged=[...byId.values()];
        cloudBulkHistoryIdsRef.current=new Set(merged.map(h=>h.id));
        return merged;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudBulkHistoryIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // dayOverridesはidを持たず日付文字列がキーのため、tagsと同じ「合成id」パターン
  // （pushIdCollectionDiff/subscribeIdCollection呼び出し時だけid:dateを合成する）を適用する
  type CloudDayOverride = {wakeTime?:string;sleepTime?:string} & {id:string};
  const cloudDayOverrideIdsRef=useRef<Set<string>|null>(null);
  const skipNextDayOverridePushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextDayOverridePushRef.current){ skipNextDayOverridePushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const withId:CloudDayOverride[]=Object.entries(dayOverrides).map(([date,ov])=>({...ov,id:date}));
      const prevIds=cloudDayOverrideIdsRef.current ?? new Set(Object.keys(dayOverrides));
      pushIdCollectionDiff(cloudUser.uid,'dayOverrides',withId,prevIds).then(newIds=>{
        if(newIds) cloudDayOverrideIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[dayOverrides,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<CloudDayOverride>(cloudUser.uid,'dayOverrides',(added,modified,removedIds)=>{
      skipNextDayOverridePushRef.current=true;
      setDayOverrides(prev=>{
        const removedSet=new Set(removedIds);
        const byDate=new Map<string,CloudDayOverride>(Object.entries(prev).map(([date,ov])=>[date,{...ov,id:date}]));
        for(const o of [...added,...modified]) byDate.set(o.id,o);
        for(const date of removedSet) byDate.delete(date);
        cloudDayOverrideIdsRef.current=new Set(byDate.keys());
        const result:Record<string,{wakeTime?:string;sleepTime?:string}>={};
        for(const [date,ov] of byDate) result[date]={wakeTime:ov.wakeTime,sleepTime:ov.sleepTime};
        return result;
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudDayOverrideIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // patternOverridesもdayOverridesと同じ「合成id」パターンだが、値が文字列（patternId）のため
  // Cloud.tsのwriteKeyedRecordが移行時に行う{value:string}ラップと同じ形で保存する
  interface CloudPatternOverride { id:string; value:string; }
  const cloudPatternOverrideIdsRef=useRef<Set<string>|null>(null);
  const skipNextPatternOverridePushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextPatternOverridePushRef.current){ skipNextPatternOverridePushRef.current=false; return; }
    const timer=setTimeout(()=>{
      const withId:CloudPatternOverride[]=Object.entries(patternOverrides).map(([date,patId])=>({id:date,value:patId}));
      const prevIds=cloudPatternOverrideIdsRef.current ?? new Set(Object.keys(patternOverrides));
      pushIdCollectionDiff(cloudUser.uid,'patternOverrides',withId,prevIds).then(newIds=>{
        if(newIds) cloudPatternOverrideIdsRef.current=newIds;
      });
    },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[patternOverrides,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeIdCollection<CloudPatternOverride>(cloudUser.uid,'patternOverrides',(added,modified,removedIds)=>{
      skipNextPatternOverridePushRef.current=true;
      setPatternOverrides(prev=>{
        const removedSet=new Set(removedIds);
        const byDate=new Map<string,string>(Object.entries(prev));
        for(const o of [...added,...modified]) byDate.set(o.id,o.value);
        for(const date of removedSet) byDate.delete(date);
        cloudPatternOverrideIdsRef.current=new Set(byDate.keys());
        return Object.fromEntries(byDate);
      });
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); cloudPatternOverrideIdsRef.current=null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  // settingsは単一オブジェクトのため、id付き配列向けのpushIdCollectionDiff/subscribeIdCollection
  // ではなくpushSettings/subscribeSettings（最後に書いた方が勝つ方式）を使う。これで
  // クラウド同期対象の全コレクション（Phase B）が完了する
  const skipNextSettingsPushRef=useRef(false);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    if(skipNextSettingsPushRef.current){ skipNextSettingsPushRef.current=false; return; }
    const timer=setTimeout(()=>{ pushSettings(cloudUser.uid,settings); },1500);
    return ()=>clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[settings,cloudUser?.uid,isPremium]);

  useEffect(()=>{
    if(!cloudUser||!isPremium) return;
    let unsub:(()=>void)|null=null;
    let active=true;
    subscribeSettings<Settings>(cloudUser.uid,(cloudSettings)=>{
      skipNextSettingsPushRef.current=true;
      setSettings(cloudSettings);
    }).then(u=>{ if(active) unsub=u; else u(); });
    return ()=>{ active=false; unsub?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[cloudUser?.uid,isPremium]);

  const maybeShowProductTour=()=>{
    if(localStorage.getItem(TOUR_COMPLETED_KEY)){ maybeShowNotifPrompt(); return; }
    setTimeout(()=>setShowWelcome(true),600);
  };
  // 起床・就寝設定は導線の最後（通知・位置情報許可の後）に確認する
  const maybeShowWakeSleepPrompt=()=>{
    if(localStorage.getItem(WAKESLEEP_ASKED_KEY)) return;
    setWsPromptWake(settings.wakeTime);
    setWsPromptSleep(settings.sleepTime);
    setShowWakeSleepPrompt(true);
  };
  // 通知の許可は、プロダクトツアーを体験して価値が伝わった後に求める
  // （アプリに触る前だと拒否されやすいため。ツアー完了時に呼ばれる）。
  // BrainBox独自の説明ポップアップは挟まず、Apple純正の許可ダイアログをそのまま出す。
  // 位置情報の「常に許可」はオンボーディングでは求めない（意図的な変更）。
  // 場所通知系の機能（買い物リストの場所通知・タスクの場所通知・忘れ物防止アラート）は
  // いずれもPRO限定で、オンボーディング時点ではユーザーはまだ何も設定していない。
  // その状態で常時位置情報を求めると①Appleの審査ガイドライン(5.1.1)上グレーになりやすく
  // ②意味も分からず反射的に拒否されやすい（iOSは一度拒否すると二度とOSダイアログを
  // 出せず設定アプリでの手動変更が必要になるため、ここで失う後戻りコストが大きい）。
  // 位置情報の許可は各機能を実際に使おうとしたタイミング（requestLocationWithDisclosure
  // 経由、ShopLocationPanel/TaskModal/ForgetAlertsPanelの各confirmAdd/saveEditing等）で
  // 求める設計に統一した。
  const maybeShowNotifPrompt=()=>{
    if(localStorage.getItem(NOTIF_ASKED_KEY)){ maybeShowWakeSleepPrompt(); return; }
    localStorage.setItem(NOTIF_ASKED_KEY,'1');
    setSettings(s=>({...s,notificationsEnabled:true}));
    requestNotifyPermission('onboarding').finally(()=>maybeShowWakeSleepPrompt());
  };
  const dismissWakeSleepPrompt=()=>{
    localStorage.setItem(WAKESLEEP_ASKED_KEY,'1');
    setShowWakeSleepPrompt(false);
  };
  const confirmWakeSleepPrompt=()=>{
    setSettings(s=>({...s,wakeTime:wsPromptWake,sleepTime:wsPromptSleep}));
    dismissWakeSleepPrompt();
  };

  const dismissAnnouncement=()=>{
    if(activeAnnouncement) markAnnouncementSeen(activeAnnouncement.id);
    setActiveAnnouncement(null);
  };
  const handleAnnouncementCta=()=>{
    const action=activeAnnouncement?.action;
    dismissAnnouncement();
    if(action==='account'){ setSettingsInitSub('account'); setSOp(true); }
  };

  const showRecommendation=(id:RecommendationId)=>{
    const nowIso=new Date().toISOString();
    setFeatureUsage(prev=>prev?{...prev,lastRecommendationShownAt:nowIso}:prev);
    setRecommendState(prev=>{
      const cur=prev[id]??{shownCount:0};
      return {...prev,[id]:{...cur,shownCount:cur.shownCount+1,lastShownAt:nowIso}};
    });
    setActiveRecommendation(id);
  };
  const dismissRecommendation=()=>{
    if(activeRecommendation){
      const id=activeRecommendation;
      const nowIso=new Date().toISOString();
      setRecommendState(prev=>{
        const cur=prev[id]??{shownCount:1};
        return {...prev,[id]:{...cur,dismissedAt:nowIso}};
      });
    }
    setActiveRecommendation(null);
  };
  const useRecommendation=()=>{
    const id=activeRecommendation;
    setActiveRecommendation(null);
    if(id==='shoppingList'){ setActiveTab('shop'); }
    else if(id==='locationReminder'){ setSettingsInitSub('notifications-shop'); setSOp(true); }
    else if(id==='repeatTask'){ openAdd(); }
  };

  // 起動から一定時間が経ったタイミングで、未使用の機能を1つだけ提案する
  // （インストールから3日以上・前回のおすすめ表示から2日以上・却下から7日以上・表示は最大2回まで）
  useEffect(()=>{
    if(!loaded||showTour||!featureUsage||recommendPickedRef.current) return;
    const timer=setTimeout(async()=>{
      if(recommendPickedRef.current) return;
      const fu=featureUsageRef.current;
      if(!fu) return;
      const nowMs=Date.now();
      if(daysBetween(new Date(fu.installedAt).getTime(),nowMs)<3) return;
      if(fu.lastRecommendationShownAt&&daysBetween(new Date(fu.lastRecommendationShownAt).getTime(),nowMs)<2) return;
      const rs=recommendStateRef.current;
      for(const def of RECOMMENDATION_DEFS){
        if(fu[def.usedKey]) continue;
        const state=rs[def.id];
        if(state){
          if(state.shownCount>=2) continue;
          if(state.dismissedAt&&daysBetween(new Date(state.dismissedAt).getTime(),nowMs)<7) continue;
        }
        if(def.requiresLocationPermission){
          const status=await checkGeofencePermissions();
          if(status.location==='denied') continue;
        }
        recommendPickedRef.current=true;
        showRecommendation(def.id);
        return;
      }
    },6000);
    return ()=>clearTimeout(timer);
  },[loaded,featureUsage]);

  // 起床時間後、初回起動時に過去の未完了タスクをポップアップで確認（スヌーズ対応）
  useEffect(()=>{
    if(!loaded) return;
    const today=todayStr();
    const nowM=toMin(now);
    const wakeM=toMin(settings.wakeTime);
    if(nowM<wakeM) return;
    // スヌーズ中か確認
    const snoozeTs=localStorage.getItem(MORNING_SNOOZE_KEY);
    if(snoozeTs){
      if(Date.now()<parseInt(snoozeTs)) return;
      localStorage.removeItem(MORNING_SNOOZE_KEY);
      morningShownRef.current=false;
      const past2=tasks.filter(t=>!t.completed&&!t.isLater&&!t.noComplete&&!!t.startTime&&!t.recurrence&&t.date===shiftDate(today,-1));
      if(past2.length>0) notify(tr('notifYesterdayTasksTitle'),tr('notifYesterdayTasksBody').replace('{n}',()=>String(past2.length)));
    }
    if(morningShownRef.current) return;
    const yesterday=shiftDate(today,-1);
    const past=tasks.filter(t=>!t.completed&&!t.isLater&&!t.noComplete&&!!t.startTime&&!t.recurrence&&t.date===yesterday);
    if(past.length===0) return;
    morningShownRef.current=true;
    setMorningTasks(past);
    setMorningSel(new Set());
  },[loaded,tasks,settings.wakeTime,now,tr]);

  // 買い物リスト通知 — ネイティブでは syncShopNotifs の事前予約が発火を担うため、
  // ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||shopNotifSettings.length===0||isNative()) return;
    const dow=new Date().getDay();
    const nowM=toMin(now);
    shopNotifSettings.forEach(s=>{
      if(!s.enabled||!s.days.includes(dow)||toMin(s.time)!==nowM) return;
      const key=`tl-shop-notif-fired-${s.id}-${todayStr()}`;
      if(localStorage.getItem(key)) return;
      const pending=shopItems.filter(i=>!i.checked);
      if(pending.length===0) return;
      localStorage.setItem(key,'1');
      const names=pending.slice(0,3).map(i=>i.name).join(language==='ja'?'・':', ')+(pending.length>3?'…':'');
      notify(tr('notifShopListTitle'),tr('notifShopListBody').replace('{n}',()=>String(pending.length)).replace('{names}',()=>names));
    });
  },[loaded,now,shopNotifSettings,shopItems,language,tr]);

  // 買い物リストの時間指定通知をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）。
  // 直近7日分の該当曜日をまとめて予約する（tasks/shopItems変更のたびに現在の未購入内容で再計算される）
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(shopNotifSettings.length===0){ syncShopNotifs([]); return; }
    const pending=shopItems.filter(i=>!i.checked);
    if(pending.length===0){ syncShopNotifs([]); return; }
    const names=pending.slice(0,3).map(i=>i.name).join(language==='ja'?'・':', ')+(pending.length>3?'…':'');
    const body=tr('notifShopListBody').replace('{n}',()=>String(pending.length)).replace('{names}',()=>names);
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number;openShop?:boolean}[]=[];
    shopNotifSettings.forEach(s=>{
      if(!s.enabled) return;
      for(let d=0;d<7;d++){
        const dt=new Date();
        dt.setDate(dt.getDate()+d);
        if(!s.days.includes(dt.getDay())) continue;
        const [hh,mm]=s.time.split(':').map(Number);
        dt.setHours(hh,mm,0,0);
        if(dt.getTime()<=nowMs) continue;
        alerts.push({id:`shop-notif-${s.id}-${d}`,title:tr('notifShopListTitle'),body,timestamp:Math.floor(dt.getTime()/1000),openShop:true});
      }
    });
    syncShopNotifs(alerts);
  },[loaded,now,shopNotifSettings,shopItems,language,tr]);

  // 起床時間にアプリを開くよう促す通知（前日の未完了タスクがあれば1つにまとめる）— ネイティブでは
  // syncWakeCheckins の事前予約が発火を担うため、ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||!(settings.wakeCheckinEnabled??true)||isNative()) return;
    const today=todayStr();
    if(toMin(now)!==toMin(settings.wakeTime)) return;
    if(localStorage.getItem(WAKE_CHECKIN_NOTIF_KEY)===today) return;
    localStorage.setItem(WAKE_CHECKIN_NOTIF_KEY,today);
    const past=tasks.filter(t=>!t.completed&&!t.isLater&&!t.noComplete&&!!t.startTime&&!t.recurrence&&t.date===shiftDate(today,-1));
    const body=past.length>0?tr('notifWakeCheckinBodyPast').replace('{n}',()=>String(past.length)):tr('notifWakeCheckinBody');
    notify(tr('notifWakeCheckinTitle'),body);
  },[loaded,now,tasks,settings.wakeTime,settings.notificationsEnabled,settings.wakeCheckinEnabled,tr]);

  // 起床時チェックイン通知をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）。
  // 直近7日分の起床時刻をまとめて予約する。当日分のみ「昨日の未完了タスク件数」を反映し、
  // それ以降の日は未来の状態が分からないため一般的な文言にする
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(!(settings.notificationsEnabled??true)||!(settings.wakeCheckinEnabled??true)){ syncWakeCheckins([]); return; }
    const wakeM=toMin(settings.wakeTime);
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number}[]=[];
    for(let d=0;d<7;d++){
      const dt=new Date();
      dt.setDate(dt.getDate()+d);
      dt.setHours(Math.floor(wakeM/60),wakeM%60,0,0);
      if(dt.getTime()<=nowMs) continue;
      let body=tr('notifWakeCheckinBody');
      if(d===0){
        const yesterday=shiftDate(todayStr(),-1);
        const past=tasks.filter(t=>!t.completed&&!t.isLater&&!t.noComplete&&!!t.startTime&&!t.recurrence&&t.date===yesterday);
        if(past.length>0) body=tr('notifWakeCheckinBodyPast').replace('{n}',()=>String(past.length));
      }
      alerts.push({id:`wake-checkin-${d}`,title:tr('notifWakeCheckinTitle'),body,timestamp:Math.floor(dt.getTime()/1000)});
    }
    syncWakeCheckins(alerts);
  },[loaded,now,tasks,settings.wakeTime,settings.notificationsEnabled,settings.wakeCheckinEnabled,tr]);

  // タスクごとのアラート（開始時・何分前・前日）— ネイティブでは syncTaskAlerts の事前予約が発火を担うため、
  // ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||isNative()) return;
    const nowMinuteMs=Math.floor(Date.now()/60000)*60000;
    let firedKeys:string[]=[];
    try{ firedKeys=JSON.parse(localStorage.getItem(TASK_ALERT_FIRED_KEY)||'[]'); }catch{}
    const newFired:string[]=[];
    const toFire:{task:Task;offset:number}[]=[];
    tasks.forEach(t=>{
      if(t.completed||t.isLater||!t.startTime||!t.date||!t.notifications?.length) return;
      const startMs=new Date(`${t.date}T${t.startTime}:00`).getTime();
      t.notifications.forEach(m=>{
        const alertMinuteMs=Math.floor((startMs-m*60000)/60000)*60000;
        if(alertMinuteMs!==nowMinuteMs) return;
        const key=`${t.id}:${m}:${t.date}`;
        if(firedKeys.includes(key)) return;
        toFire.push({task:t,offset:m});
        newFired.push(key);
      });
    });
    if(toFire.length===0) return;
    localStorage.setItem(TASK_ALERT_FIRED_KEY,JSON.stringify([...firedKeys,...newFired].slice(-500)));
    toFire.forEach(({task,offset})=>{
      notify(task.name,taskAlertBody(task.startTime!,offset,tr));
    });
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // タスクごとのアラートをネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）。
  // iOSは同時に予約できるローカル通知が最大64件までのため、直近60件に絞って予約する
  // （手前のアラートが消化されれば次回実行時に自動で繰り上がる）
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(!(settings.notificationsEnabled??true)){ syncTaskAlerts([]); return; }
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number}[]=[];
    tasks.forEach(t=>{
      if(t.completed||t.isLater||!t.startTime||!t.date||!t.notifications?.length) return;
      const startMs=new Date(`${t.date}T${t.startTime}:00`).getTime();
      t.notifications.forEach(m=>{
        const fireMs=startMs-m*60000;
        if(fireMs<=nowMs) return;
        alerts.push({
          id:`task-alert-${t.id}-${m}`,
          title:t.name,
          body:taskAlertBody(t.startTime!,m,tr),
          timestamp:Math.floor(fireMs/1000),
        });
      });
    });
    alerts.sort((a,b)=>a.timestamp-b.timestamp);
    syncTaskAlerts(alerts.slice(0,60));
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // 締切管理（PRO機能）の通知 — ネイティブでは syncDeadlineAlerts の事前予約が発火を担うため、
  // ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||isNative()) return;
    const nowMinuteMs=Math.floor(Date.now()/60000)*60000;
    let firedKeys:string[]=[];
    try{ firedKeys=JSON.parse(localStorage.getItem(DEADLINE_ALERT_FIRED_KEY)||'[]'); }catch{}
    const newFired:string[]=[];
    const toFire:{task:Task;fire:DeadlineFire}[]=[];
    tasks.forEach(t=>{
      if(t.completed||!t.deadlineAt||!t.deadlineNotify) return;
      computeDeadlineFires(t.deadlineAt,t.deadlineNotify).forEach(fire=>{
        const fireMinuteMs=Math.floor(fire.fireMs/60000)*60000;
        if(fireMinuteMs!==nowMinuteMs) return;
        const key=`${t.id}:${fire.key}`;
        if(firedKeys.includes(key)) return;
        toFire.push({task:t,fire});
        newFired.push(key);
      });
    });
    if(toFire.length===0) return;
    localStorage.setItem(DEADLINE_ALERT_FIRED_KEY,JSON.stringify([...firedKeys,...newFired].slice(-500)));
    toFire.forEach(({task,fire})=>{
      notify(task.name,deadlineAlertBody(task.name,fire,tr));
    });
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // 締切管理（PRO機能）の通知をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(!(settings.notificationsEnabled??true)){ syncDeadlineAlerts([]); return; }
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number}[]=[];
    tasks.forEach(t=>{
      if(t.completed||!t.deadlineAt||!t.deadlineNotify) return;
      computeDeadlineFires(t.deadlineAt,t.deadlineNotify).forEach(fire=>{
        if(fire.fireMs<=nowMs) return;
        alerts.push({
          id:`deadline-${t.id}-${fire.key}`,
          title:t.name,
          body:deadlineAlertBody(t.name,fire,tr),
          timestamp:Math.floor(fire.fireMs/1000),
        });
      });
    });
    alerts.sort((a,b)=>a.timestamp-b.timestamp);
    syncDeadlineAlerts(alerts.slice(0,60));
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // 経過確認フォローアップ（タスク完了時に設定した、後日様子を確認する通知）— ネイティブでは
  // syncFollowUpAlerts の事前予約が発火を担うため、ここは常時フォアグラウンドが前提のWeb/開発環境向け
  // フォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||isNative()) return;
    const nowMs=Date.now();
    let firedKeys:string[]=[];
    try{ firedKeys=JSON.parse(localStorage.getItem(FOLLOW_UP_ALERT_FIRED_KEY)||'[]'); }catch{}
    const newFired:string[]=[];
    const toFire:Task[]=[];
    tasks.forEach(t=>{
      if(t.completed||!t.followUpSourceId||!t.followUpRevealAt) return;
      const fireMs=new Date(t.followUpRevealAt).getTime();
      if(fireMs>nowMs||firedKeys.includes(t.id)) return;
      toFire.push(t);
      newFired.push(t.id);
    });
    if(toFire.length===0) return;
    localStorage.setItem(FOLLOW_UP_ALERT_FIRED_KEY,JSON.stringify([...firedKeys,...newFired].slice(-500)));
    toFire.forEach(t=>notify(tr('followUpNotifTitle'),t.name));
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // 経過確認フォローアップの通知をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(!(settings.notificationsEnabled??true)){ syncFollowUpAlerts([]); return; }
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number}[]=[];
    tasks.forEach(t=>{
      if(t.completed||!t.followUpSourceId||!t.followUpRevealAt) return;
      const fireMs=new Date(t.followUpRevealAt).getTime();
      if(fireMs<=nowMs) return;
      alerts.push({id:`follow-up-${t.id}`,title:tr('followUpNotifTitle'),body:t.name,timestamp:Math.floor(fireMs/1000)});
    });
    alerts.sort((a,b)=>a.timestamp-b.timestamp);
    syncFollowUpAlerts(alerts.slice(0,60));
  },[loaded,now,tasks,settings.notificationsEnabled,tr]);

  // 「あとでやる」に長時間放置されているタスクの通知 — ネイティブでは syncLaterStaleAlerts の
  // 事前予約が発火を担うため、ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||isNative()) return;
    const hours=settings.laterReminderHours??72;
    if(hours<=0) return;
    if(inSleepWindow(toMin(now),toMin(settings.wakeTime),toMin(settings.sleepTime))) return;
    const thresholdMs=hours*3600*1000;
    const nowTs=Date.now();
    let notifiedKeys:string[]=[];
    try{ notifiedKeys=JSON.parse(localStorage.getItem(LATER_NOTIFIED_KEY)||'[]'); }catch{}
    const stale=tasks.filter(t=>t.isLater&&!t.completed&&t.laterSince
      &&(nowTs-new Date(t.laterSince).getTime())>=thresholdMs
      &&!notifiedKeys.includes(`${t.id}:${t.laterSince}`));
    if(stale.length===0) return;
    localStorage.setItem(LATER_NOTIFIED_KEY,JSON.stringify([...notifiedKeys,...stale.map(t=>`${t.id}:${t.laterSince}`)]));
    const names=stale.slice(0,3).map(t=>t.name).join(language==='ja'?'・':', ')+(stale.length>3?'…':'');
    notify(tr('notifLaterStaleTitle'),tr('notifLaterStaleBody').replace('{n}',()=>String(stale.length)).replace('{names}',()=>names));
  },[loaded,now,tasks,settings.notificationsEnabled,settings.laterReminderHours,settings.wakeTime,settings.sleepTime,language,tr]);

  // 「あとでやる」放置タスクの通知をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）。
  // タスクごとにlaterSince+設定時間の絶対時刻で予約し、就寝時間帯に重なる場合は起床時刻まで後ろ倒しする。
  // タスクが完了していなければSTALE_REPEAT_HOURSごとに最大STALE_MAX_REPEATS回まで再通知する
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    const hours=settings.laterReminderHours??72;
    if(!(settings.notificationsEnabled??true)||hours<=0){ syncLaterStaleAlerts([]); return; }
    const nowMs=Date.now();
    const alerts:{id:string;title:string;body:string;timestamp:number}[]=[];
    tasks.forEach(t=>{
      if(!t.isLater||t.completed||!t.laterSince) return;
      const baseMs=new Date(t.laterSince).getTime()+hours*3600*1000;
      let lastFireMs=-1;
      for(let i=0;i<STALE_MAX_REPEATS;i++){
        const rawFireMs=baseMs+i*STALE_REPEAT_HOURS*3600000;
        if(rawFireMs<=nowMs) continue;
        const fireMs=adjustFireForSleep(rawFireMs,hours,settings.wakeTime,settings.sleepTime);
        // 就寝時間帯を挟むSTALE_REPEAT_HOURS間隔の複数回が同じ起床時刻に後ろ倒しされると、
        // 同じタスクについて全く同じ内容の通知が同時刻に重複してしまうため、直前と同じ時刻ならスキップする
        if(fireMs===lastFireMs) continue;
        lastFireMs=fireMs;
        alerts.push({id:`later-stale-${t.id}-${i}`,title:tr('notifLaterStaleTitle'),body:tr('notifLaterStaleBodySingle').replace('{name}',()=>t.name),timestamp:Math.floor(fireMs/1000)});
      }
    });
    syncLaterStaleAlerts(alerts.slice(0,60));
  },[loaded,tasks,settings.laterReminderHours,settings.notificationsEnabled,settings.wakeTime,settings.sleepTime,tr]);

  // 空き時間が5分続いたら「あとでやる」タスクの消化を提案
  // ネイティブでは syncFreeSlotAlerts の事前予約が発火を担うため、
  // ここは常時フォアグラウンドが前提のWeb/開発環境向けフォールバックとしてのみ動作する
  useEffect(()=>{
    if(!loaded||!(settings.notificationsEnabled??true)||!(settings.freeSlotNotifyEnabled??true)||isNative()) return;
    const laterPool=tasks.filter(t=>t.isLater&&!t.completed);
    if(laterPool.length===0) return;
    const today=todayStr();
    const nowM=toMin(now);
    const slots=calcFreeSlots(tasks,today,settings);
    const activeSlot=slots.find(sl=>nowM>=toMin(sl.start)+5&&nowM<toMin(sl.end));
    if(!activeSlot) return;
    const key=`tl-freeslot-notif-${today}-${activeSlot.start}`;
    if(localStorage.getItem(key)) return;
    localStorage.setItem(key,'1');
    const first=laterPool[0];
    const body=laterPool.length>1?tr('notifFreeTimeBodyMulti').replace('{name}',()=>first.name).replace('{n}',()=>String(laterPool.length)):tr('notifFreeTimeBodySingle').replace('{name}',()=>first.name);
    notify(tr('notifFreeTimeTitle'),body);
  },[loaded,now,tasks,settings,settings.notificationsEnabled,tr]);

  // 空き時間の開始5分後をネイティブに事前スケジュール（バックグラウンド/未起動でも発火させるため）
  useEffect(()=>{
    if(!loaded||!isNative()) return;
    if(!(settings.notificationsEnabled??true)||!(settings.freeSlotNotifyEnabled??true)){ syncFreeSlotAlerts([]); return; }
    const laterPool=tasks.filter(t=>t.isLater&&!t.completed);
    if(laterPool.length===0){ syncFreeSlotAlerts([]); return; }
    const first=laterPool[0];
    const body=laterPool.length>1?tr('notifFreeTimeBodyMulti').replace('{name}',()=>first.name).replace('{n}',()=>String(laterPool.length)):tr('notifFreeTimeBodySingle').replace('{name}',()=>first.name);
    const today=todayStr();
    const nowMs=Date.now();
    const alerts=calcFreeSlots(tasks,today,settings)
      .map(sl=>({
        id:`free-slot-${today}-${sl.start}`,
        title:tr('notifFreeTimeTitle'),
        body,
        timestamp:Math.floor((new Date(`${today}T${sl.start}:00`).getTime()+5*60000)/1000),
      }))
      .filter(a=>a.timestamp*1000>nowMs);
    syncFreeSlotAlerts(alerts);
  },[loaded,now,tasks,settings,settings.notificationsEnabled,tr]);

  const filteredTasks = useMemo(()=>{
    // プロダクトツアー中はサンプルタスクを表示にだけ合成する（実データには保存しない）
    const source=showTour?[...tasks,...tourSampleTasks]:tasks;
    const base=activeCategory
      ?source.filter(t=>t.category===activeCategory)
      :tabFilter.length>0
        ?source.filter(t=>!(t.category&&tabFilter.includes(t.category)))
        :source.filter(t=>!t.category||customTabs.find(ct=>ct.id===t.category)?.showInAll!==false);
    return base.filter(t=>!t.allDay);
  },[tasks,activeCategory,customTabs,tabFilter,showTour,tourSampleTasks]);
  const laterTasks    = useMemo(()=>filteredTasks.filter(t=>t.isLater),[filteredTasks]);
  const pendingCount  = useMemo(()=>laterTasks.filter(t=>!t.completed).length,[laterTasks]);
  const shopPending   = useMemo(()=>shopItems.filter(i=>!i.checked).length,[shopItems]);
  const activeLocationRegionCount = useMemo(()=>
    shopLocations.filter(l=>l.enabled).length
    + tasks.filter(t=>!t.completed&&t.locationNotify&&t.location&&t.id!==modal.task?.id).length
    + forgetAlerts.filter(a=>a.enabled).length,
  [shopLocations,tasks,modal.task,forgetAlerts]);
  const weekStartsOn  = settings.weekStartsOn??0;
  const weekDates     = useMemo(()=>getWeekDates(weekAnchor,weekStartsOn),[weekAnchor,weekStartsOn]);
  const taskDateSet   = useMemo(()=>new Set(filteredTasks.filter(t=>!t.isLater&&t.startTime).map(t=>t.date)),[filteredTasks]);
  const {day,month,year} = useMemo(()=>getDateInfo(date),[date]);
  const today = todayStr();
  const headerDateTitle = useMemo(()=>language==='ja'?`${year}年${month}月`:language==='ko'?`${year}년 ${month}월`:language==='zh-TW'?`${year}年${month}月`:language==='es'?`${MONTH_NAMES_ES[month-1].slice(0,3).replace(/^./,c=>c.toUpperCase())} ${year}`:language==='pt'?`${MONTH_NAMES_PT[month-1].slice(0,3).replace(/^./,c=>c.toUpperCase())} ${year}`:language==='vi'?`T${month} ${year}`:language==='th'?`${MONTH_NAMES_TH_SHORT[month-1]} ${year}`:language==='id'?`${MONTH_NAMES_ID[month-1].slice(0,3)} ${year}`:`${MONTH_NAMES_EN[month-1].slice(0,3)} ${year}`,[language,year,month]);

  const effectiveSettings = useMemo(()=>{
    const patId=patternOverrides[date];
    const pat=patId?lifePatterns.find(p=>p.id===patId):null;
    const ov=dayOverrides[date]??{};
    return {...settings,
      wakeTime:  ov.wakeTime  ?? pat?.wakeTime  ?? settings.wakeTime,
      sleepTime: ov.sleepTime ?? pat?.sleepTime ?? settings.sleepTime,
    };
  },[settings,dayOverrides,date,patternOverrides,lifePatterns]);
  // 複数日表示（PC版）用、任意の日付の起床・就寝時刻を計算する版。effectiveSettingsと
  // 同じロジックだが単一のdate stateに縛られないよう関数化している
  const settingsForDate=(d:string)=>{
    const patId=patternOverrides[d];
    const pat=patId?lifePatterns.find(p=>p.id===patId):null;
    const ov=dayOverrides[d]??{};
    return {
      wakeTime:  ov.wakeTime  ?? pat?.wakeTime  ?? settings.wakeTime,
      sleepTime: ov.sleepTime ?? pat?.sleepTime ?? settings.sleepTime,
    };
  };
  const settingsForDateRef = useRef(settingsForDate);
  useEffect(()=>{settingsForDateRef.current=settingsForDate;});
  // 複数日表示（PC版のみ、第1段階の1日表示がデフォルト）
  const [viewMode,setViewMode] = useState<'1day'|'3day'|'7day'>('1day');
  const multiDayDates = useMemo(()=>{
    const n = viewMode==='7day'?7:viewMode==='3day'?3:1;
    return Array.from({length:n},(_,i)=>shiftDate(date,i));
  },[date,viewMode]);
  const multiDayLabel=(d:string)=>{
    const {month,day}=getDateInfo(d);
    const dow=new Date(d+'T12:00:00').getDay();
    return `${month}/${day}(${dayNameFor(language,dow)})`;
  };

  // タスクの複数選択・一括操作（PC版、複数日表示限定）。単一日Timelineは絶対配置・ドラッグ等が
  // 絡み合っていて選択モードを継ぎ足すと複雑化するため、MultiDayColumnの単純な縦積みリストにのみ対応する
  const [selectMode,setSelectMode] = useState(false);
  const [selectedIds,setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteConfirm,setBulkDeleteConfirm] = useState(false);
  const toggleSelectId=(id:string)=>setSelectedIds(prev=>{
    const next=new Set(prev);
    if(next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const visibleMultiDayTaskIds = useMemo(()=>{
    const dateSet=new Set(multiDayDates);
    return filteredTasks.filter(t=>!t.isLater&&t.startTime&&dateSet.has(t.date)).map(t=>t.id);
  },[filteredTasks,multiDayDates]);
  const bulkCompleteSelected=()=>{
    setTasks(prev=>prev.map(t=>selectedIds.has(t.id)?{...t,completed:true}:t));
    setSelectedIds(new Set());
  };
  const bulkDeleteSelected=()=>{
    setTasks(prev=>prev.filter(t=>!selectedIds.has(t.id)));
    setSelectedIds(new Set());
    setBulkDeleteConfirm(false);
  };
  // 1日表示に戻った・デスクトップでなくなった時は選択モードごと破棄する（選択対象のUI自体が消えるため）
  useEffect(()=>{
    if(!isDesktop||viewMode==='1day'){ setSelectMode(false); setSelectedIds(new Set()); }
  },[isDesktop,viewMode]);
  // 7日表示に入った時だけ右パネルをデフォルトで畳む（7列がパネル分の幅を奪われると
  // 横スクロールが発生しやすいため）。viewModeが変化した時にしか発火しないので、
  // 7日表示のまま手動で開き直した状態はこのeffectに上書きされない
  useEffect(()=>{
    if(viewMode==='7day') setPanelCollapsed(true);
  },[viewMode]);

  // タスクの所要時間クイック設定（PC版、複数日表示限定）。MultiDayColumnの時刻ラベルをクリックすると、
  // TaskModalを開かずその場でDUR_OPTSのピッカーを出す（「まとめて整理」というPC版の方針に合わせ、
  // 複数日表示から時間だけ素早く調整できるようにした。所要時間自体は元々TaskModalから設定可能）
  const [durationPickerFor,setDurationPickerFor] = useState<{task:Task;x:number;y:number}|null>(null);
  const openDurationPicker=(t:Task,e:React.MouseEvent)=>setDurationPickerFor({task:t,x:e.clientX,y:e.clientY});
  const setTaskDuration=(id:string,v:number)=>{
    setTasks(prev=>prev.map(t=>t.id===id?{...t,duration:v}:t));
    setDurationPickerFor(null);
  };

  // Drag task from あとでやる to timeline
  const startDrag=(task:Task,x:number,y:number)=>{
    setDragTask(task);
    setDragPos({x,y});
    setActiveTab(null);
  };
  const openTimePicker=(type:'wake'|'sleep')=>{
    setTimePickerValue(type==='wake'?effectiveSettings.wakeTime:effectiveSettings.sleepTime);
    setTimePickerTarget(type);
  };

  // 複数日表示（PC版）: MultiDayColumn内の行をmousedownした時点で呼ばれ、5px動いたら実際の
  // ドラッグに昇格させる（Timeline/FreeTimeCardのmouseStart/mouseArmedパターンと同じ閾値判定）。
  // mdDragTaskRef経由で最新値を読むため、このeffect自体はマウント時に一度だけ登録すればよい
  const mdMouseStart = useRef<{x:number;y:number;task:Task}|null>(null);
  const mdMouseArmed = useRef(false);
  const armMdDrag=(task:Task,e:React.MouseEvent)=>{ mdMouseStart.current={x:e.clientX,y:e.clientY,task}; mdMouseArmed.current=false; };
  useEffect(()=>{
    const colAt=(x:number):string|null=>{
      for(const el of Array.from(document.querySelectorAll<HTMLElement>('[data-mdcol]'))){
        const r=el.getBoundingClientRect();
        if(x>=r.left&&x<=r.right) return el.dataset.mdcol!;
      }
      return null;
    };
    // カーソルの縦位置から「ドラッグ中の行を除いた、この列の何番目に差し込むか」を求める。
    // DOM上はドラッグ中の行（半透明のまま）もまだ描画されているため、その行より後ろにヒットした
    // 場合はインデックスを1つ戻し、「ドラッグ中の行を除いた並び」での位置に揃える
    const rowInsertIndex=(colDate:string,y:number,excludeId:string):number=>{
      const col=document.querySelector<HTMLElement>(`[data-mdcol="${colDate}"]`);
      if(!col) return 0;
      const rowEls=Array.from(col.querySelectorAll<HTMLElement>('[data-mdrow]'));
      let idx=rowEls.length;
      for(let i=0;i<rowEls.length;i++){
        const r=rowEls[i].getBoundingClientRect();
        if(y<r.top+r.height/2){ idx=i; break; }
      }
      const selfIdx=rowEls.findIndex(el=>el.dataset.mdrow===excludeId);
      if(selfIdx!==-1&&idx>selfIdx) idx-=1;
      return idx;
    };
    // 差し込み位置（前後のタスクの時刻の中間、5分単位に丸め）から新しい開始時刻を計算する。
    // 複数日表示のMultiDayColumnは時刻軸を持たない単純な縦積みリストのため、ドラッグで並び替えた
    // 結果から逆算して時刻を決める方式にしてある（絶対座標→時刻変換のTimelineとは別の仕組み）
    const computeInsertTime=(colDate:string,idx:number,excludeId:string):string=>{
      const ds=settingsForDateRef.current(colDate);
      const wMin=toMin(ds.wakeTime);
      const adjM=(t:string)=>{const m=toMin(t);return m<wMin?m+1440:m;};
      const sMin=adjM(ds.sleepTime);
      const dayTasks=tasksRef.current
        .filter(t=>t.date===colDate&&!t.isLater&&t.startTime&&t.id!==excludeId)
        .sort((a,b)=>adjM(a.startTime!)-adjM(b.startTime!));
      const prevMin=idx>0?adjM(dayTasks[idx-1].startTime!):wMin;
      const nextMin=idx<dayTasks.length?adjM(dayTasks[idx].startTime!):sMin;
      const mid=Math.max(prevMin,Math.min(nextMin,Math.round((prevMin+nextMin)/2/5)*5));
      return fromMin(mid);
    };
    const onMove=(e:MouseEvent)=>{
      if(mdDragTaskRef.current){
        setMdDragPos({x:e.clientX,y:e.clientY});
        const col=colAt(e.clientX);
        setMdDragOverDate(col);
        setMdDragPreviewTime(col?computeInsertTime(col,rowInsertIndex(col,e.clientY,mdDragTaskRef.current.id),mdDragTaskRef.current.id):null);
        return;
      }
      if(!mdMouseStart.current||mdMouseArmed.current) return;
      if(Math.abs(e.clientX-mdMouseStart.current.x)>5||Math.abs(e.clientY-mdMouseStart.current.y)>5){
        mdMouseArmed.current=true;
        setMdDragTask(mdMouseStart.current.task);
        setMdDragPos({x:e.clientX,y:e.clientY});
      }
    };
    const onUp=(e:MouseEvent)=>{
      if(mdDragTaskRef.current){
        const dragged=mdDragTaskRef.current;
        const target=colAt(e.clientX);
        if(target){
          const idx=rowInsertIndex(target,e.clientY,dragged.id);
          const newTime=computeInsertTime(target,idx,dragged.id);
          setTasks(prev=>prev.map(tk=>tk.id===dragged.id?{...tk,date:target,startTime:newTime}:tk));
          logAnalyticsEvent('timeline_task_moved');
        }
        setMdDragTask(null);
        setMdDragOverDate(null);
        setMdDragPreviewTime(null);
      }
      mdMouseStart.current=null;
      mdMouseArmed.current=false;
    };
    document.addEventListener('mousemove',onMove);
    document.addEventListener('mouseup',onUp);
    return ()=>{
      document.removeEventListener('mousemove',onMove);
      document.removeEventListener('mouseup',onUp);
    };
  },[]);

  useEffect(()=>{
    if(!dragTask) return;
    const calcTime=(clientY:number)=>{
      if(yToTimeRef.current) return yToTimeRef.current(clientY);
      const header=document.querySelector('header');
      const headerBottom=header?header.getBoundingClientRect().bottom:130;
      const wakeMin=toMin(settings.wakeTime);
      const rawMin=wakeMin+(clientY+(mainRef.current?.scrollTop??0)-headerBottom-16)/PX_PER_MIN;
      const snapped=Math.round(rawMin/5)*5;
      return fromMin(Math.max(0,Math.min(24*60,snapped))%(24*60));
    };
    const TRASH_H=100;
    const isInBottomZone=(y:number)=>y>window.innerHeight-TRASH_H;
    const isInTrash=(x:number,y:number)=>isInBottomZone(y)&&x>=window.innerWidth/2;
    const isInLater=(x:number,y:number)=>isInBottomZone(y)&&x<window.innerWidth/2;
    // タッチ・マウス共通のドラッグ追従/ドロップ処理。座標(x,y)だけを受け取り、
    // TouchEvent/MouseEventどちらから呼ばれても同じ判定になるようにする
    const onMoveXY=(x:number,y:number)=>{
      setDragPos({x,y});
      setOverTrash(isInTrash(x,y));
      setOverLater(isInLater(x,y));
      if(!isInBottomZone(y)) setDropTime(calcTime(y));
    };
    const onEndXY=(x:number,y:number)=>{
      if(isInTrash(x,y)){
        if(dragTask.recurrence){
          setPendingDragDelete(dragTask);
        } else {
          setTasks(prev=>prev.filter(tk=>tk.id!==dragTask.id));
          logAnalyticsEvent('task_deleted');
        }
      } else if(isInLater(x,y)){
        setTasks(prev=>prev.map(tk=>tk.id===dragTask.id
          ? {...tk,isLater:true,startTime:null,laterSince:tk.laterSince??new Date().toISOString()}
          : tk
        ));
      } else {
        const time=calcTime(y);
        if(dragTask.recurrence){
          setPendingDragMove({task:dragTask,time});
        } else {
          setTasks(prev=>prev.map(tk=>tk.id===dragTask.id
            ? dragTask.isLater ? {...tk,isLater:false,startTime:time,date,laterSince:undefined,notifications:tk.notifications?.length?tk.notifications:[0]} : {...tk,startTime:time}
            : tk
          ));
          logAnalyticsEvent(dragTask.isLater?'later_task_moved_to_timeline':'timeline_task_moved');
        }
      }
      setDragTask(null);
      setDropTime(null);
      setOverTrash(false);
      setOverLater(false);
      setTourDragSignal(n=>n+1);
    };
    const onMove=(e:TouchEvent)=>{ e.preventDefault(); const t=e.touches[0]; onMoveXY(t.clientX,t.clientY); };
    const onEnd=(e:TouchEvent)=>{ const t=e.changedTouches[0]; onEndXY(t.clientX,t.clientY); };
    const onMouseMove=(e:MouseEvent)=>{ onMoveXY(e.clientX,e.clientY); };
    const onMouseUp=(e:MouseEvent)=>{ onEndXY(e.clientX,e.clientY); };
    document.addEventListener('touchmove',onMove,{passive:false});
    document.addEventListener('touchend',onEnd);
    document.addEventListener('mousemove',onMouseMove);
    document.addEventListener('mouseup',onMouseUp);
    return ()=>{
      document.removeEventListener('touchmove',onMove);
      document.removeEventListener('touchend',onEnd);
      document.removeEventListener('mousemove',onMouseMove);
      document.removeEventListener('mouseup',onMouseUp);
    };
  },[dragTask,settings,date]);

  const addShopItem  = (name:string) => { setShopItems(prev=>[...prev,{id:uid(),name,checked:false}]); logAnalyticsEvent('shopping_item_created'); };
  const toggleShop   = (id:string)   => setShopItems(prev=>{
    const now=Date.now();
    const target=prev.find(i=>i.id===id);
    if(target&&!target.checked) logAnalyticsEvent('shopping_item_completed');
    return prev
      .map(i=>i.id===id?{...i,checked:!i.checked,purchasedAt:!i.checked?new Date().toISOString():(i.purchasedAt)}:i)
      .filter(i=>!(i.checked&&i.purchasedAt&&now-new Date(i.purchasedAt).getTime()>=7*24*60*60*1000));
  });
  const deleteShop   = (id:string)   => setShopItems(prev=>prev.filter(i=>i.id!==id));
  const editShopItem = (id:string, name:string) => setShopItems(prev=>prev.map(i=>i.id===id?{...i,name}:i));

  const addCustomTab=()=>{
    const newTab:CustomTab={id:uid(),name:`${tr('newTabDefaultName')}${customTabs.length+1}`};
    setCustomTabs(prev=>[...prev,newTab]);
    setActiveCat(newTab.id);
    setEditTabId(newTab.id);
    setEditTabName(newTab.name);
  };
  const saveEditTab=()=>{
    if(!editTabId) return;
    const n=editTabName.trim();
    if(n) setCustomTabs(prev=>prev.map(t=>t.id===editTabId?{...t,name:n}:t));
    setEditTabId(null);
  };
  const deleteCustomTab=(id:string)=>{
    setCustomTabs(prev=>prev.filter(t=>t.id!==id));
    if(activeCategory===id) setActiveCat(null);
    setEditTabId(null);
  };

  const updateTask = (data: Omit<Task,'id'>) => {
    if(!modal.task) return;
    const id = modal.task.id;
    setTasks(prev=>prev.map(t=>t.id===id?{...t,...data,id}:t));
  };

  const openAdd  = (prefillTime?:string) => setModal({open:true,task:null,prefillTime,prefillCategory:activeCategory??undefined});
  const openEdit = (task:Task) => setModal({open:true,task});
  const openEditIconSheet=(task:Task)=>setModal({open:true,task,iconSheet:true});
  const closeModal = () => setModal({open:false,task:null});

  // PCレイアウト向けキーボードショートカット（isDesktop時のみ・モバイルのタッチ操作には影響しない）。
  // 入力欄にフォーカスがある間は文字入力を優先し、ショートカットとして横取りしない。
  // この effect は mdDrag系（マウント時に一度だけ登録・refでstale closure回避）とは違い、
  // 依存配列に使用するstateをすべて並べて毎回再登録する方式——キー入力は低頻度なので
  // 再登録コストを気にする必要が無く、refを増やさず済むシンプルな実装を優先した
  useEffect(()=>{
    if(!isDesktop) return;
    const onKey=(e:KeyboardEvent)=>{
      const el=e.target as HTMLElement|null;
      const isTyping=el&&(el.tagName==='INPUT'||el.tagName==='TEXTAREA'||el.isContentEditable);
      if(e.key==='Escape'){
        if(showShortcutsHelp){setShowShortcutsHelp(false);return;}
        if(modal.open){closeModal();return;}
        if(colorPickTarget){setColorPickTarget(null);return;}
        if(timePickerTarget){setTimePickerTarget(null);return;}
        if(durationPickerFor){setDurationPickerFor(null);return;}
        if(searchOpen){setSearchOpen(false);return;}
        if(statsOpen){setStatsOpen(false);return;}
        if(calendarOpen){setCalOp(false);return;}
        if(settingsOpen){setSOp(false);return;}
        if(bulkDeleteConfirm){setBulkDeleteConfirm(false);return;}
        if(selectMode){setSelectMode(false);setSelectedIds(new Set());return;}
        return;
      }
      if(isTyping) return;
      if(modal.open||searchOpen||statsOpen||calendarOpen||settingsOpen||durationPickerFor||showShortcutsHelp) return;
      if(e.key==='n'||e.key==='N'){e.preventDefault();openAdd();return;}
      if(e.key==='/'){e.preventDefault();setSearchOpen(true);return;}
      if(e.key==='?'){e.preventDefault();setShowShortcutsHelp(true);return;}
      if(e.key==='t'||e.key==='T'){const nd=todayStr();setDate(nd);setWeekAnchor(nd);return;}
      if(e.key==='ArrowLeft'){const nd=shiftDate(date,-1);setDate(nd);setWeekAnchor(nd);return;}
      if(e.key==='ArrowRight'){const nd=shiftDate(date,1);setDate(nd);setWeekAnchor(nd);return;}
      if(e.key==='1'){setViewMode('1day');return;}
      if(e.key==='3'){setViewMode('3day');return;}
      if(e.key==='7'){setViewMode('7day');return;}
      if((e.key==='s'||e.key==='S')&&viewMode!=='1day'){
        setSelectMode(m=>{ if(m) setSelectedIds(new Set()); return !m; });
        return;
      }
      if((e.key==='a'||e.key==='A')&&selectMode){
        e.preventDefault();
        setSelectedIds(new Set(visibleMultiDayTaskIds));
        return;
      }
      if((e.key==='Delete'||e.key==='Backspace')&&selectMode&&selectedIds.size>0){
        e.preventDefault();
        setBulkDeleteConfirm(true);
        return;
      }
    };
    document.addEventListener('keydown',onKey);
    return ()=>document.removeEventListener('keydown',onKey);
  },[isDesktop,modal.open,colorPickTarget,timePickerTarget,durationPickerFor,showShortcutsHelp,searchOpen,statsOpen,calendarOpen,settingsOpen,bulkDeleteConfirm,selectMode,selectedIds,viewMode,visibleMultiDayTaskIds,date]);

  const bulkAddTasks = (newTasks:Omit<Task,'id'>[], endTime:string) => {
    const withIds=newTasks.map(t=>({...t,id:uid()}));
    setTasks(prev=>[...prev,...withIds]);
    if(withIds.length>0){
      const entry:BulkHistoryEntry={id:uid(),name:withIds[0].name||'',startTime:withIds[0].startTime||'',endTime,dates:withIds.map(t=>t.date||'').sort(),taskIds:withIds.map(t=>t.id),registeredAt:new Date().toISOString(),icon:withIds[0].icon||'task'};
      setBulkHistory(prev=>[entry,...prev].slice(0,20));
    }
  };
  const bulkHistoryDelete = (entryId:string) => {
    const entry=bulkHistory.find(e=>e.id===entryId);
    if(entry) setTasks(prev=>prev.filter(t=>!entry.taskIds.includes(t.id)));
    setBulkHistory(prev=>prev.filter(e=>e.id!==entryId));
  };
  const bulkHistoryEdit = (entryId:string, name:string, startTime:string, endTime:string, icon:string, color:string) => {
    const entry=bulkHistory.find(e=>e.id===entryId);
    if(!entry) return;
    const t2m=(t:string)=>{const [h,m]=t.split(':').map(Number);return h*60+m;};
    const duration=Math.max(0,t2m(endTime)-t2m(startTime));
    setTasks(prev=>prev.map(t=>entry.taskIds.includes(t.id)?{...t,name,startTime,duration,icon,color}:t));
    setBulkHistory(prev=>prev.map(e=>e.id===entryId?{...e,name,startTime,endTime,icon,color}:e));
  };

  const applyPattern = (dates:string[], patternId:string|null) => {
    setPatternOverrides(prev=>{
      const next={...prev};
      dates.forEach(d=>{ if(patternId===null){delete next[d];}else{next[d]=patternId;} });
      return next;
    });
  };

  const saveTasks = (data:Omit<Task,'id'>[]) => {
    const newTasks=data.map(d=>({...d,id:uid()}));
    setTasks(prev=>{
      if(!modal.task) return [...prev,...newTasks];
      // 編集中の既存タスクを「繰り返し」に切り替えた場合、dataは複数インスタンスになる。
      // 元のタスク1件を取り除いた上で、生成されたシリーズ全体を追加する
      if(newTasks.length>1) return [...prev.filter(t=>t.id!==modal.task!.id),...newTasks];
      return prev.map(t=>t.id===modal.task!.id?{...newTasks[0],id:t.id}:t);
    });
    if(showTour&&!modal.task) setTourTaskSavedSignal(n=>n+1);
    if(!modal.task){
      logAnalyticsEvent('task_created',{mode:newTasks[0].isLater?'later':newTasks[0].recurrence?'recurring':'scheduled'});
      if(newTasks[0].isLater) logAnalyticsEvent('later_task_created');
      else if(newTasks[0].startTime) logAnalyticsEvent('timeline_task_added');
    }
    const wasTimeNotify=(modal.task?.notifications?.length??0)>0;
    const wasLocNotify=modal.task?.locationNotify??false;
    if(!wasTimeNotify&&(newTasks[0].notifications?.length??0)>0) logAnalyticsEvent('time_notification_created');
    if(!wasLocNotify&&newTasks[0].locationNotify) logAnalyticsEvent('location_notification_created');
    closeModal();
  };
  // PC版右パネルの「あとでやる」タブ下半分に常設ドッキング表示しているTaskModal専用の保存処理。
  // ポップアップ版のsaveTasksと違い、閉じるモーダル自体が存在しないのでcloseModal()は呼ばない。
  // 代わりにdockedFormKeyをインクリメントし、ドッキング先のTaskModalにkey propとして渡すことで
  // Reactにコンポーネントを丸ごと作り直させ（全useStateが初期値に戻る）、次の入力に備えて
  // フォームを空の状態にリセットする
  const saveDockedLaterTask = (data:Omit<Task,'id'>[]) => {
    const newTasks=data.map(d=>({...d,id:uid()}));
    setTasks(prev=>[...prev,...newTasks]);
    logAnalyticsEvent('task_created',{mode:newTasks[0].isLater?'later':newTasks[0].recurrence?'recurring':'scheduled'});
    if(newTasks[0].isLater) logAnalyticsEvent('later_task_created');
    else if(newTasks[0].startTime) logAnalyticsEvent('timeline_task_added');
    if(newTasks[0].notifications?.length??0) logAnalyticsEvent('time_notification_created');
    if(newTasks[0].locationNotify) logAnalyticsEvent('location_notification_created');
    setDockedFormKey(k=>k+1);
  };
  // 繰り返しタスク編集の「完了」確認ポップアップ（recConfirm）から呼ばれる。
  // 'one': 編集中のインスタンス1件のみ更新し、新しいseriesIdを発行してシリーズから切り離す
  // （以後「すべての予定を変更/削除」等の対象から外れる。所要時間やメモ等、名前・繰り返し設定・
  // 開始時刻以外の項目を個別編集しても、後で別の回から「すべて」を押すと上書きされてしまう
  // 不具合があったため、個別編集した回は項目を問わず一括操作の対象外にする設計にした）。
  // 'all': 同じseriesId（レガシーデータはsameRecurringSeriesが名前・繰り返し設定・開始時刻で
  // 代替判定）を持つ全インスタンスに反映する。レガシーデータはこの操作を機にseriesIdを
  // 新規発行し、以後は安定した判定に移行する
  const finalizeRecurringEdit = (scope:'one'|'all') => {
    if(!recConfirm) return;
    const {task:orig,data:d} = recConfirm;
    if(scope==='one'){
      const detachedId=uid();
      setTasks(prev=>prev.map(t=>t.id===orig.id?{...t,...d,id:t.id,seriesId:detachedId}:t));
    } else {
      const sid=orig.seriesId??uid();
      setTasks(prev=>prev.map(t=>
        sameRecurringSeries(t,orig)
          ?{...t,name:d.name,startTime:d.startTime,duration:d.duration,memo:d.memo,icon:d.icon,color:d.color,category:d.category,tags:d.tags,notifications:d.notifications,
            incompleteReminder:d.incompleteReminder,subtasks:d.subtasks,pinned:d.pinned,allDay:d.allDay,
            locationNotify:d.locationNotify,location:d.location,address:d.address,seriesId:sid,noComplete:d.noComplete}
          :t
      ));
    }
    setRecConfirm(null);
    closeModal();
  };
  // VoiceCapturePopup（ウィジェットの「音声でタスク追加」）専用。TaskModalを介さず、
  // 認識結果をそのまま「あとでやる」タスクとして保存する。saveTasks（末尾に追加）ではなく
  // 配列の先頭に追加し、「あとでやる」一覧を開いた時に一番上へ来るようにする
  const addVoiceLaterTask = (text:string) => {
    const newTask:Task = {
      id:uid(), name:text, startTime:null, duration:0, memo:'', icon:defaultIconKey(text),
      completed:false, date, isLater:true,
    };
    setTasks(prev=>[newTask,...prev]);
    logAnalyticsEvent('task_created',{mode:'later'});
    logAnalyticsEvent('later_task_created');
  };
  const subtaskToggle = (taskId:string, subtaskId:string) =>
    setTasks(prev=>prev.map(t=>t.id===taskId
      ?{...t,subtasks:t.subtasks?.map(s=>s.id===subtaskId?{...s,completed:!s.completed}:s)}
      :t));
  const delTask  = (id:string, seriesOf?:Task) => {
    if(seriesOf){
      setTasks(prev=>prev.filter(t=>!sameRecurringSeries(t,seriesOf)));
    } else {
      setTasks(prev=>prev.filter(t=>t.id!==id));
    }
    logAnalyticsEvent('task_deleted');
  };
  const toggle   = (id:string) => setTasks(prev=>{
    const target=prev.find(t=>t.id===id);
    const becameComplete=!!(target&&!target.completed);
    if(becameComplete) logAnalyticsEvent('task_completed');
    const now=Date.now();
    const base = prev
      .map(t=>t.id===id?{...t,completed:!t.completed,completedAt:!t.completed?new Date().toISOString():t.completedAt}:t)
      .filter(t=>!(t.isLater&&t.completed&&t.completedAt&&now-new Date(t.completedAt).getTime()>=7*24*60*60*1000));
    if(becameComplete&&target&&target.followUpEnabled){
      const revealMs = target.followUpCustomDate
        ? new Date(target.followUpCustomDate).getTime()
        : now+(target.followUpDays??3)*24*60*60*1000;
      const followUpTask:Task = {
        id:uid(), name:(target.followUpNote?.trim())||tr('followUpDefaultName').replace('{name}',()=>target.name),
        startTime:null, duration:0, memo:'', icon:target.icon, completed:false, date:todayStr(), isLater:true,
        laterSince:new Date().toISOString(), followUpSourceId:target.id, followUpRevealAt:new Date(revealMs).toISOString(),
      };
      return [...base, followUpTask];
    }
    return base;
  });
  // 「あとでやる」一覧のドラッグ並び替え確定時に1回だけ呼ばれる。tasks配列内での
  // 該当タスク群のスロット位置はそのままに、中身の並び順だけorderedIdsの順序に差し替える
  const reorderLaterTasks=(orderedIds:string[])=>setTasks(prev=>{
    const idSet=new Set(orderedIds);
    let cursor=0;
    return prev.map(t=>{
      if(!idSet.has(t.id)) return t;
      const replacement=prev.find(x=>x.id===orderedIds[cursor]);
      cursor++;
      return replacement??t;
    });
  });
  const moveToTimeline=(task:Task)=>setModal({open:true,task:{...task,isLater:false}});
  const handleMorningAction=(type:'done'|'later')=>{
    const ids=morningSelected;
    setTasks(prev=>prev.map(t=>{
      if(!ids.has(t.id)) return t;
      if(type==='done') return {...t,completed:true};
      return {...t,isLater:true,startTime:null,postponedCount:(t.postponedCount??0)+1,lastPostponedDate:todayStr(),laterSince:t.laterSince??new Date().toISOString()};
    }));
    const remaining=(morningTasks||[]).filter(t=>!ids.has(t.id));
    if(remaining.length===0){setMorningTasks(null);}
    else{setMorningTasks(remaining);setMorningSel(new Set());}
  };
  const handleMorningSnooze=(minutes:number)=>{
    const ts=Date.now()+minutes*60*1000;
    localStorage.setItem(MORNING_SNOOZE_KEY,String(ts));
    setMorningTasks(null);
    morningShownRef.current=false;
  };
  const handleMorningClose=()=>{
    setMorningTasks(null);
    morningShownRef.current=true;
  };
  const carryOver=()=>{
    const next=shiftDate(date,1);
    setTasks(prev=>{
      const toMove=prev.filter(t=>t.date===date&&!t.completed&&!t.isLater);
      const rest=prev.filter(t=>!(t.date===date&&!t.completed&&!t.isLater));
      return [...rest,...toMove.map(t=>({...t,id:uid(),date:next}))];
    });
    setDate(next); setSOp(false);
  };

  if(!loaded) return <div className="flex h-screen items-center justify-center text-gray-400">{tr('loading')}</div>;

  return (
    <div className={isDesktop?"bg-white font-sans flex flex-col":"max-w-md mx-auto bg-white font-sans flex flex-col"}
      style={{height:'100%',...(isDesktop?{paddingRight:panelCollapsed?'0px':'380px'}:{})}}>
      {/* ── Header ── */}
      <header className="z-30 bg-gray-50 flex-shrink-0" style={{paddingTop:'env(safe-area-inset-top)'}}>
        <div className="px-4 pt-1 pb-0">
          {/* Date + nav（PC版はロゴ/ワードマーク・中央日付ナビ・右アイコン列の3分割、モバイルは既存のまま） */}
          {isDesktop?(
          <div className="flex items-center justify-between mb-1 gap-3">
            <button onClick={()=>{const d=todayStr();setDate(d);setWeekAnchor(d);setActiveCat(null);}}
              className="flex items-center gap-2 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/app-icons/mint.png" alt="" className="w-7 h-7 rounded-lg shrink-0"/>
              <span className="text-[15px] font-bold text-gray-800 whitespace-nowrap">BrainBox</span>
            </button>
            <div className="flex items-center gap-1 min-w-0">
              <button onClick={()=>{const nd=shiftDate(date,-1);setDate(nd);setWeekAnchor(nd);}}
                className="w-7 h-7 flex items-center justify-center text-gray-400 shrink-0"><AppIcons.caretLeft size={16}/></button>
              <span className="text-base font-bold text-gray-800 truncate min-w-0 whitespace-nowrap">{headerDateTitle}</span>
              <button onClick={()=>{const nd=shiftDate(date,1);setDate(nd);setWeekAnchor(nd);}}
                className="w-7 h-7 flex items-center justify-center text-gray-400 shrink-0"><AppIcons.caretRight size={16}/></button>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <div className="flex items-center bg-gray-200 rounded-full p-0.5 mr-2">
                {([['1day',tr('viewMode1Day')],['3day',tr('viewMode3Day')],['7day',tr('viewMode7Day')]] as const).map(([vm,label])=>(
                  <button key={vm} onClick={()=>setViewMode(vm)}
                    className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${viewMode===vm?'bg-[var(--c-primary)] text-white':'text-gray-500'}`}>
                    {label}
                  </button>
                ))}
              </div>
              {viewMode!=='1day'&&(
                <button onClick={()=>{setSelectMode(m=>!m);setSelectedIds(new Set());}}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors mr-2 ${selectMode?'bg-[var(--c-primary)] text-white':'bg-gray-200 text-gray-500'}`}>
                  {selectMode?tr('multiSelectExitButton'):tr('multiSelectButton')}
                </button>
              )}
              <button onClick={()=>setSettings(s=>({...s,showFreeCard:!(s.showFreeCard??true)}))}
                className={`relative h-7 rounded-full font-medium whitespace-nowrap transition-colors duration-200 mr-1 ${(settings.showFreeCard??true)?'bg-[var(--c-primary)] text-white':'bg-gray-200 text-gray-500'}`}
                style={{fontSize:'12px',paddingLeft:(settings.showFreeCard??true)?'10px':'26px',paddingRight:(settings.showFreeCard??true)?'26px':'10px',transition:'padding 0.2s, background-color 0.2s'}}>
                {tr('headerFreeTimeToggle')}
                <span className="absolute top-1.5 w-4 h-4 bg-white rounded-full" style={{boxShadow:'0 1px 3px rgba(0,0,0,0.2)',transition:'left 0.2s',left:(settings.showFreeCard??true)?'calc(100% - 22px)':'6px'}}/>
              </button>
              <button onClick={()=>{const d=todayStr();setDate(d);setWeekAnchor(d);setActiveCat(null);}}
                className="px-2.5 h-8 rounded-lg text-xs font-semibold text-gray-500 hover:bg-gray-100">
                {tr('todayButton')}
              </button>
              <button onClick={()=>setStatsOpen(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.stats size={20}/></button>
              <button onClick={()=>setShowShortcutsHelp(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.question size={20}/></button>
              <button onClick={()=>setCalOp(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.calendar size={20}/></button>
              <button onClick={()=>setSearchOpen(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.search size={20}/></button>
              <button onClick={()=>{setSettingsInitSub(undefined);setSOp(true);}} className="relative w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.settings size={20}/>{announcementsUnread&&<span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[var(--c-primary)]"/>}</button>
            </div>
          </div>
          ):(
          <div className="flex items-center justify-between mb-1 gap-2">
            <div className="flex items-center gap-2 min-w-0">
            <span className="text-2xl font-bold text-gray-900 truncate min-w-0">{headerDateTitle}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button onClick={()=>setSettings(s=>({...s,showFreeCard:!(s.showFreeCard??true)}))}
                className={`relative h-7 rounded-full font-medium whitespace-nowrap transition-colors duration-200 mr-1 ${(settings.showFreeCard??true)?'bg-[var(--c-primary)] text-white':'bg-gray-200 text-gray-500'}`}
                style={{fontSize:'12px',paddingLeft:(settings.showFreeCard??true)?'10px':'26px',paddingRight:(settings.showFreeCard??true)?'26px':'10px',transition:'padding 0.2s, background-color 0.2s'}}>
                {tr('headerFreeTimeToggle')}
                <span className="absolute top-1.5 w-4 h-4 bg-white rounded-full" style={{boxShadow:'0 1px 3px rgba(0,0,0,0.2)',transition:'left 0.2s',left:(settings.showFreeCard??true)?'calc(100% - 22px)':'6px'}}/>
              </button>
              <button onClick={()=>setCalOp(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.calendar size={24}/></button>
              <button onClick={()=>setSearchOpen(true)} className="w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.search size={24}/></button>
              <button onClick={()=>{setSettingsInitSub(undefined);setSOp(true);}} className="relative w-8 h-8 flex items-center justify-center text-gray-400"><AppIcons.settings size={24}/>{announcementsUnread&&<span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[var(--c-primary)]"/>}</button>
            </div>
          </div>
          )}

          {/* Week calendar */}
          <div className={`grid grid-cols-7 pt-1 pb-0.5 ${isDesktop?'border-t border-gray-100 mt-1 pt-2':''}`}
            onTouchStart={e=>{weekSwX.current=e.touches[0].clientX;weekSwY.current=e.touches[0].clientY;}}
            onTouchEnd={e=>{
              const dx=e.changedTouches[0].clientX-weekSwX.current;
              const dy=e.changedTouches[0].clientY-weekSwY.current;
              if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5) setWeekAnchor(shiftDate(weekAnchor,dx<0?7:-7));
            }}>
            {weekDayOrder(weekStartsOn).map((dow,i)=>{
              const d=weekDates[i];
              const isSel=d===date, isToday=d===today;
              return (
                <button key={i} onClick={()=>{setDate(d);setWeekAnchor(d);}} className="flex flex-col items-center py-1">
                  <span className="text-[13px] font-medium text-gray-400">{dayNameFor(language,dow)}</span>
                  <span className={`w-8 h-8 flex items-center justify-center rounded-full font-bold transition-colors ${isSel?'bg-[var(--c-primary)] text-white':isToday?'bg-gray-200 text-gray-900':'text-gray-600'}`} style={{fontSize:'17px'}}>
                    {new Date(d+'T12:00:00').getDate()}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Category filter tabs */}
        <div className="bg-gray-50 flex items-end">
          <div className="flex-1 min-w-0 tabs-scroll flex items-end pl-3 pt-2" style={{overflowX:'auto',WebkitOverflowScrolling:'touch',overflowY:'hidden',touchAction:'pan-x'}}>
          {(()=>{const totalZ=1+customTabs.length;return(
          <button onClick={()=>{setActiveCat(null);setEditTabId(null);}} className="shrink-0 relative"
            style={activeCategory===null?{
              width:'80px',padding:'7px 12px 9px',background:'var(--c-primary)',color:'white',fontWeight:700,fontSize:'0.875rem',
              border:'none',borderRadius:'14px 14px 0 0',marginBottom:'-2px',zIndex:totalZ,
              boxShadow:'0 4px 12px rgba(0,0,0,0.10)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
            }:{
              width:'80px',padding:'5px 12px',background:'#FFFFFF',color:'#6B7280',fontWeight:600,fontSize:'0.875rem',
              border:'none',borderRadius:'14px 14px 0 0',marginBottom:'2px',zIndex:totalZ,
              boxShadow:'0 4px 10px rgba(0,0,0,0.08)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
            }}>{tr('fileTabAll')}</button>);})()}
          {customTabs.map((tab,i)=>{
            const active=activeCategory===tab.id;
            const tabZ=customTabs.length-i;
            return (
              <button key={tab.id} onClick={()=>{
                setActiveCat(active?null:tab.id);
              }} className="shrink-0 relative"
                style={active?{
                  width:'80px',padding:'7px 12px 9px',background:'var(--c-primary)',color:'white',fontWeight:700,fontSize:'0.875rem',
                  border:'none',borderRadius:'14px 14px 0 0',marginBottom:'-2px',zIndex:tabZ,
                  boxShadow:'0 4px 12px rgba(0,0,0,0.10)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                }:{
                  width:'80px',padding:'5px 12px',background:'#FFFFFF',color:'#6B7280',fontWeight:600,fontSize:'0.875rem',
                  border:'none',borderRadius:'14px 14px 0 0',marginBottom:'2px',zIndex:tabZ,
                  boxShadow:'0 4px 10px rgba(0,0,0,0.08)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                }}>{tab.name}</button>
            );
          })}
          <button onClick={()=>{setSettingsInitSub('tabs');setSOp(true);}}
            className="shrink-0 w-8 h-7 flex items-center justify-center text-gray-400 text-xl font-light ml-1 mb-0.5">+</button>
          <div className="shrink-0" style={{width:'12px'}}/>
          </div>
          {activeCategory===null&&(
            <button onClick={()=>setShowTabFilter(true)}
              className="shrink-0 w-9 h-8 flex items-center justify-center mb-1 mr-2"
              style={{color:'#9CA3AF'}}>
              <AppIcons.filter size={18}/>
            </button>
          )}
        </div>

        {/* All-day strip — sticky, aligned with timeline CARD_LEFT */}
        {(()=>{
          const allDayTasks=tasks.filter(t=>t.allDay&&t.date===date&&!t.isLater&&(activeCategory===null?(customTabs.find(ct=>ct.id===t.category)?.showInAll!==false):t.category===activeCategory));
          if(allDayTasks.length===0) return null;
          return (
            <div className="flex items-center bg-white border-b border-gray-100 py-2 gap-3" style={{paddingLeft:'12px'}}>
              <div className="flex items-center gap-1 shrink-0">
                <AppIcons.wake size={13} className="text-gray-400"/>
                <span className="text-xs text-gray-400 font-medium whitespace-nowrap">{tr('allDayLabel')}</span>
              </div>
              <div className="flex gap-4 overflow-x-auto flex-1 pr-3" style={{scrollbarWidth:'none',WebkitOverflowScrolling:'touch'}}>
                {allDayTasks.map(t=>(
                  <button key={t.id} onClick={()=>openEdit(t)}
                    className="inline-flex items-center gap-1.5 shrink-0">
                    <span className={`text-sm font-medium ${t.completed?'text-gray-400 line-through':'text-gray-700'}`}>{t.name}</span>
                    {t.noComplete ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-gray-300 shrink-0"/>
                    ) : (
                      <span className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${t.completed?'border-[var(--c-primary)] bg-[var(--c-primary)]':'border-gray-400'}`}
                        onClick={e=>{e.stopPropagation();toggle(t.id);}}>
                        {t.completed&&<span className="w-1.5 h-1.5 rounded-full bg-white"/>}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
      </header>

      {/* ── Timeline ── */}
      {(!isDesktop||viewMode==='1day')?(
      <main ref={mainRef} className="px-3 pt-3 flex-1 overflow-y-auto lg:max-w-[760px] lg:mx-auto lg:w-full" style={{paddingBottom:'calc(3.5rem + env(safe-area-inset-bottom))'}}
        onTouchStart={e=>{mainSwX.current=e.touches[0].clientX;mainSwY.current=e.touches[0].clientY;}}
        onTouchEnd={e=>{
          if(dragTask) return;
          const dx=e.changedTouches[0].clientX-mainSwX.current;
          const dy=e.changedTouches[0].clientY-mainSwY.current;
          if(Math.abs(dx)>50&&Math.abs(dx)>Math.abs(dy)*1.5){const nd=shiftDate(date,dx<0?1:-1);setDate(nd);setWeekAnchor(nd);}
        }}>
        <Timeline date={date} tasks={filteredTasks} later={laterTasks} settings={effectiveSettings} now={now}
          onToggle={toggle} onEdit={openEdit} onEditIconSheet={openEditIconSheet} onAddAtTime={openAdd}
          onDragStart={startDrag} dragTaskId={dragTask?.id} yToTimeRef={yToTimeRef} layoutYRef={layoutYRef} globalTags={globalTags}
          todayHistory={moveHistory.find(h=>h.date===date)} onSubtaskToggle={subtaskToggle}
          lifePatterns={lifePatterns} patternOverrides={patternOverrides}
          onPickColor={(target)=>{if(!isPremium){setAppProPrompt(true);return;}setColorPickTarget(target);}}
          onEditTime={openTimePicker}
          onOpenLater={()=>{if(showTour) return;setActiveTab('later');}}
          onViewFollowUp={setFollowUpViewTask}
          customTabs={activeCategory===null?customTabs:[]}/>
      </main>
      ):(
      <main className="flex-1 overflow-x-auto overflow-y-hidden flex">
        {multiDayDates.map(d=>{
          const ds=settingsForDate(d);
          return (
            <MultiDayColumn key={d} date={d} label={multiDayLabel(d)} isToday={d===today}
              tasks={filteredTasks} wakeTime={ds.wakeTime} sleepTime={ds.sleepTime}
              onEdit={openEdit}
              onAdd={()=>{setDate(d);setWeekAnchor(d);openAdd('09:00');}}
              onDragStart={armMdDrag} dragTaskId={mdDragTask?.id} isDragOver={mdDragOverDate===d}
              selectMode={selectMode} selectedIds={selectedIds} onToggleSelect={toggleSelectId}
              onSetDuration={openDurationPicker} compact={viewMode==='7day'}/>
          );
        })}
      </main>
      )}

      {/* ── 複数日表示（PC版）タスク一括操作バー ── */}
      {selectMode&&(
        <div className="fixed bottom-6 z-50 flex items-center gap-3 bg-white rounded-2xl shadow-2xl border border-gray-100 px-4 py-2.5"
          style={{left:'calc(220px + (100% - 220px - 380px) / 2)',transform:'translateX(-50%)'}}>
          <span className="text-sm font-semibold text-gray-900 whitespace-nowrap">{tr('selectedCountLabel').replace('{n}',String(selectedIds.size))}</span>
          <button onClick={()=>setSelectedIds(new Set(visibleMultiDayTaskIds))}
            className="text-xs font-semibold text-gray-500 whitespace-nowrap">{tr('selectAllButton')}</button>
          <div className="w-px h-5 bg-gray-200"/>
          <button onClick={bulkCompleteSelected} disabled={selectedIds.size===0}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--c-primary)] text-white whitespace-nowrap disabled:opacity-40">
            {tr('multiSelectCompleteButton')}
          </button>
          <button onClick={()=>setBulkDeleteConfirm(true)} disabled={selectedIds.size===0}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#D97A7A] text-white whitespace-nowrap disabled:opacity-40">
            {tr('multiSelectDeleteButton')}
          </button>
          <button onClick={()=>{setSelectMode(false);setSelectedIds(new Set());}}
            className="text-xs font-semibold text-gray-400 whitespace-nowrap">{tr('cancelButton')}</button>
        </div>
      )}
      {bulkDeleteConfirm&&(
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>setBulkDeleteConfirm(false)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-1">{tr('multiSelectDeleteConfirmTitle')}</p>
            <p className="text-sm text-gray-500 mb-6">{tr('multiSelectDeleteConfirmBody').replace('{n}',String(selectedIds.size))}</p>
            <div className="space-y-3">
              <button onClick={bulkDeleteSelected}
                className="w-full py-3.5 bg-[#D97A7A] rounded-2xl text-sm font-semibold text-white">{tr('deleteTaskButton')}</button>
              <button onClick={()=>setBulkDeleteConfirm(false)}
                className="w-full py-2.5 text-sm text-gray-400 font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}
      {durationPickerFor&&(
        <div className="fixed inset-0 z-[150]" onClick={()=>setDurationPickerFor(null)}>
          <div className="absolute bg-white rounded-2xl shadow-2xl border border-gray-100 p-2 flex flex-wrap gap-1.5"
            style={{
              left:Math.min(durationPickerFor.x,window.innerWidth-232),
              top:Math.min(durationPickerFor.y,window.innerHeight-220),
              width:'216px',
            }}
            onClick={e=>e.stopPropagation()}>
            {durOptsFor(language).map(({v,l})=>(
              <button key={v} onClick={()=>setTaskDuration(durationPickerFor.task.id,v)}
                className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-semibold ${(durationPickerFor.task.duration??0)===v?'bg-[var(--c-primary)] text-white':'bg-gray-100 text-gray-600'}`}>
                {l}
              </button>
            ))}
          </div>
        </div>
      )}
      {showShortcutsHelp&&(
        <div className="fixed inset-0 z-[200] bg-black/40 flex items-center justify-center" onClick={()=>setShowShortcutsHelp(false)}>
          <div className="bg-white w-full max-w-sm rounded-3xl px-5 pt-5 pb-6 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-4">{tr('shortcutsHelpTitle')}</p>
            <div className="space-y-2.5">
              {([
                ['N',tr('shortcutNewTask')],
                ['/',tr('shortcutSearch')],
                ['T',tr('shortcutToday')],
                ['← →',tr('shortcutDateNav')],
                ['1 / 3 / 7',tr('shortcutViewMode')],
                ['S',tr('shortcutSelectMode')],
                ['A',tr('shortcutSelectAll')],
                ['Delete',tr('shortcutDeleteSelected')],
                ['Esc',tr('shortcutEscape')],
                ['?',tr('shortcutHelp')],
              ] as const).map(([key,label])=>(
                <div key={key} className="flex items-center justify-between gap-3">
                  <span className="text-sm text-gray-600">{label}</span>
                  <kbd className="shrink-0 bg-gray-100 text-gray-700 text-xs font-semibold px-2 py-1 rounded-lg whitespace-nowrap">{key}</kbd>
                </div>
              ))}
            </div>
            <button onClick={()=>setShowShortcutsHelp(false)}
              className="w-full mt-5 py-2.5 bg-gray-100 text-gray-900 rounded-xl text-sm font-semibold">{tr('closeButton')}</button>
          </div>
        </div>
      )}

      {/* ── Bottom bar ── */}
      {/* デスクトップでは常時表示のサイドバー（BottomTabs）がこの役割を兼ねるため非表示にする */}
      {!isDesktop&&(
      <div
        className="fixed bottom-0 left-0 right-0 z-40 max-w-md mx-auto bg-gray-50 rounded-t-2xl"
        style={{boxShadow:'0 -4px 16px rgba(0,0,0,0.10)'}}
        onTouchStart={e=>setTouchY(e.touches[0].clientY)}
        onTouchEnd={e=>{ if(touchY-e.changedTouches[0].clientY>30) setActiveTab('later'); }}
      >
        <div className="flex">
          {([['later',tr('laterTabLabel'),pendingCount],['shop',tr('shopTabLabel'),shopPending]] as const).map(([tab,label,cnt],i)=>(
            <button key={tab} onClick={()=>setActiveTab(t=>t===tab?null:tab)}
              className={`flex-1 flex items-center justify-center gap-2 py-3 transition-colors ${i===0?'border-r border-gray-300':''} ${activeTab===tab?'bg-gray-100':''}`}>
              <span className={`text-base font-semibold ${activeTab===tab?'text-gray-900':'text-gray-500'}`}>{label}</span>
              {cnt>0&&<span className="text-[12px] bg-[var(--c-primary)] text-white min-w-[20px] h-[20px] rounded-full flex items-center justify-center font-bold px-1">{cnt}</span>}
            </button>
          ))}
        </div>
        <div style={{height:'env(safe-area-inset-bottom)'}}/>

      </div>
      )}

      {/* ── Wake/Sleep color picker ── */}
      {colorPickTarget&&(
        <div className="fixed inset-0 z-[120] bg-black/40 flex items-end justify-center lg:items-center" onClick={()=>setColorPickTarget(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-8 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex justify-center mb-4"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
            <div className="flex items-center gap-2 mb-4">
              <p className="text-[15px] font-semibold text-gray-900">{tr('wakeSleepIconColorTitle').replace('{label}',()=>tr(colorPickTarget==='wake'?'timelineWake':'timelineSleep'))}</p>
              <span className="bg-gray-700 text-white rounded px-1.5 leading-none" style={{fontSize:'9px',fontWeight:700,paddingTop:'3px',paddingBottom:'3px'}}>PRO</span>
            </div>
            <div className="flex flex-wrap gap-3">
              {['#94CFC8',...TASK_COLORS.filter(Boolean)].map((c,i)=>{
                const cur=colorPickTarget==='wake'?(settings.wakeColor||'#94CFC8'):(settings.sleepColor||'#94CFC8');
                return <button key={i} onClick={()=>{setSettings(prev=>({...prev,[colorPickTarget==='wake'?'wakeColor':'sleepColor']:c}));setColorPickTarget(null);}}
                  className={`w-9 h-9 rounded-full border-2 transition-all ${cur===c?'border-gray-700 scale-110':'border-transparent'}`}
                  style={{background:c}}/>;
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Wake/Sleep time picker ── */}
      {timePickerTarget&&(
        <div className="fixed inset-0 z-[120] bg-black/40 flex items-end justify-center lg:items-center" onClick={()=>setTimePickerTarget(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex justify-center mb-4"><div className="w-10 h-1 bg-gray-200 rounded-full"/></div>
            <p className="text-[15px] font-semibold text-gray-900 mb-5">{tr('wakeSleepTimeChangeTitle').replace('{label}',()=>tr(timePickerTarget==='wake'?'timelineWake':'timelineSleep'))}</p>
            <div className="flex items-center justify-center mb-6">
              <input type="time" value={timePickerValue} onChange={e=>setTimePickerValue(e.target.value)}
                className="text-3xl font-bold text-gray-900 border-b-2 border-gray-300 focus:border-[var(--c-primary)] outline-none bg-transparent text-center py-2"/>
            </div>
            <button onClick={()=>{
              if(timePickerValue){setSettingConfirm({type:timePickerTarget,newTime:timePickerValue});}
              setTimePickerTarget(null);
            }} className="w-full py-3.5 rounded-2xl text-[15px] font-semibold text-white" style={{background:'var(--c-primary)'}}>{tr('taskModalDone')}</button>
          </div>
        </div>
      )}

      {/* ── FAB ── */}
      <div className="fixed z-50" style={{bottom:'calc(3.5rem + env(safe-area-inset-bottom))',right:isDesktop?(panelCollapsed?'1rem':'calc(380px + 1rem)'):'1rem'}} data-tour="fab-add">
        <button onClick={()=>openAdd()}
          className="w-14 h-14 bg-[var(--c-primary)] text-white rounded-full shadow-2xl active:bg-gray-700"
          style={{display:'grid',placeItems:'center'}}>
          <AppIcons.plus size={28} className="block"/>
        </button>
      </div>

      {/* ── Bottom sheet（デスクトップでは常時表示のサイドバーとして表示） ── */}
      {(activeTab||(isDesktop&&!panelCollapsed))&&(
        <BottomTabs activeTab={activeTab??'later'} onSwitchTab={setActiveTab} onClose={()=>setActiveTab(null)}
          tasks={filteredTasks} shopItems={shopItems} pendingCount={pendingCount} shopPending={shopPending}
          onToggle={toggle} onEdit={openEdit} onViewFollowUp={setFollowUpViewTask}
          onAddShop={addShopItem} onToggleShop={toggleShop} onDeleteShop={deleteShop} onEditShop={editShopItem}
          onReorderLater={reorderLaterTasks}
          shopNotifSettings={shopNotifSettings} onShopNotifSettings={setShopNotifSettings}
          shopLocations={shopLocations} onShopLocations={setShopLocations}
          isPremium={isPremium} onOpenPro={()=>{setActiveTab(null);setSettingsInitSub('premium');setSOp(true);}}
          notificationsEnabled={settings.notificationsEnabled??true}
          onEnableNotifications={()=>setSettings(s=>({...s,notificationsEnabled:true}))}
          isDesktop={isDesktop} customTabs={customTabs}
          currentDate={date} globalTags={globalTags}
          onOpenTagSettings={()=>{setSettingsInitSub('tags');setSOp(true);}}
          atLocationLimit={activeLocationRegionCount>=MAX_MONITORED_REGIONS}
          onOpenBulkInput={()=>{setSettingsInitSub('bulkInput');setSOp(true);}}
          onSaveDockedTask={saveDockedLaterTask} dockedFormKey={dockedFormKey}
          onRequestLocationPermission={requestLocationWithDisclosure}/>
      )}

      {/* ── 右パネルの開閉トグル（PC版のみ） ── */}
      {isDesktop&&(
        <button onClick={()=>setPanelCollapsed(v=>!v)}
          className="fixed z-50 w-6 h-12 bg-white border border-gray-200 rounded-l-lg flex items-center justify-center shadow-md active:bg-gray-50"
          style={{top:'calc(50% - 24px)',right:panelCollapsed?'0px':'380px'}}>
          {panelCollapsed?<AppIcons.caretLeft size={14} className="text-gray-400"/>:<AppIcons.caretRight size={14} className="text-gray-400"/>}
        </button>
      )}

      {/* あとでやる FAB */}
      {activeTab==='later'&&!isDesktop&&(
        <div className="fixed right-4 z-[60]" style={{bottom:'calc(1.5rem + env(safe-area-inset-bottom))'}}>
          <button onClick={()=>{setActiveTab(null);openAdd();}}
            className="w-14 h-14 bg-[var(--c-primary)] text-white rounded-full shadow-2xl active:bg-gray-700"
            style={{display:'grid',placeItems:'center'}}><AppIcons.plus size={28} className="block"/></button>
        </div>
      )}

      {/* ── Drag overlay ── */}
      {dragTask&&(()=>{
        const wakeMinDrag=toMin(settings.wakeTime);
        const dropMinRaw=dropTime?toMin(dropTime):0;
        const adjDropMin=dropMinRaw<wakeMinDrag?dropMinRaw+1440:dropMinRaw;
        return (
        <div className="fixed inset-0 z-[70] pointer-events-none">
          {/* Drop time line */}
          {dropTime&&!overTrash&&!overLater&&(
            <div className="absolute right-0 flex items-center justify-end"
              style={{top:`${layoutYRef.current?layoutYRef.current(adjDropMin):dragPos.y}px`,left:'68px'}}>
              <span className="bg-gray-600 text-white text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 mr-2">{dropTime}</span>
            </div>
          )}
          {/* Floating card */}
          {!overTrash&&!overLater&&(
            <div style={{
              position:'absolute',
              left:`${Math.max(8,Math.min(dragPos.x-70,window.innerWidth-180))}px`,
              top:`${dragPos.y-60}px`,
              transform:'rotate(-3deg) scale(1.05)',
            }}>
              <div className="bg-white rounded-2xl shadow-2xl border border-gray-100 px-4 py-3 w-44">
                <p className="text-sm font-bold text-gray-900 truncate">{dragTask?.name}</p>
                <p className="text-xs text-[var(--c-primary)] mt-0.5 font-semibold">{dropTime??tr('dragToPlaceLabel')}</p>
              </div>
            </div>
          )}
          {/* Bottom drop zones */}
          <div className="absolute bottom-0 left-0 right-0 h-24 flex">
            <div className={`flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors ${overLater?'bg-[var(--c-primary)]':'bg-pink-50'}`}>
              <AppIcons.postponed size={28} className={overLater?'text-white':'text-[var(--c-primary)]'}/>
              <span className={`text-xs font-bold ${overLater?'text-white':'text-[var(--c-primary)]'}`}>{tr('moveToLaterButton')}</span>
            </div>
            <div className={`flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors ${overTrash?'bg-[#D97A7A]':'bg-red-50'}`}>
              <AppIcons.trash size={28} className={overTrash?'text-white':'text-[#D97A7A]'}/>
              <span className={`text-xs font-bold ${overTrash?'text-white':'text-[#D97A7A]'}`}>{tr('deleteTaskButton')}</span>
            </div>
          </div>
        </div>
        );
      })()}

      {/* ── 複数日表示（PC版）カラム間ドラッグのフローティングカード ── */}
      {mdDragTask&&(
        <div className="fixed z-[70] pointer-events-none"
          style={{left:`${Math.min(mdDragPos.x+14,window.innerWidth-180)}px`,top:`${mdDragPos.y+14}px`}}>
          <div className="bg-white rounded-xl shadow-2xl border border-gray-100 px-3 py-2 w-40">
            <p className="text-xs font-bold text-gray-900 truncate">{mdDragTask.name}</p>
            <p className="text-[11px] mt-0.5" style={{color:mdDragPreviewTime?'var(--c-primary)':'#9CA3AF',fontWeight:mdDragPreviewTime?700:400}}>
              {mdDragPreviewTime??mdDragTask.startTime}
            </p>
          </div>
        </div>
      )}

      {/* ── Setting time confirm popup ── */}
      {settingConfirm&&(()=>{
        const activePatId=patternOverrides[date];
        const activePat=activePatId?lifePatterns.find(p=>p.id===activePatId):null;
        const clearPattern=()=>setPatternOverrides(prev=>{const n={...prev};delete n[date];return n;});
        return(
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>setSettingConfirm(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-1">{tr('wakeSleepTimeChangeTitle').replace('{label}',()=>tr(settingConfirm.type==='wake'?'timelineWake':'timelineSleep'))}</p>
            <p className="text-sm text-gray-500 mb-3">{tr('settingConfirmNewTimeNote').replace('{time}',()=>settingConfirm.newTime)}</p>
            {activePat&&(
              <div className="bg-orange-50 border border-orange-100 rounded-xl px-3 py-2.5 mb-5">
                <p className="text-xs text-orange-500 font-medium">{tr('patternAppliedNote').replace('{name}',()=>activePat.name)}</p>
                <p className="text-xs text-orange-400 mt-0.5">{tr('patternWillClearNote')}</p>
              </div>
            )}
            {!activePat&&<div className="mb-3"/>}
            <div className="space-y-3">
              <button onClick={()=>{
                const key=settingConfirm.type==='wake'?'wakeTime':'sleepTime';
                if(activePat) clearPattern();
                setDayOverrides(prev=>({...prev,[date]:{...prev[date],[key]:settingConfirm.newTime}}));
                setSettingConfirm(null);
              }} className="w-full py-3.5 bg-gray-100 rounded-2xl text-sm font-semibold text-gray-900">{tr(activePat?'clearPatternAndChangeTodayButton':'changeTodayOnlyButton')}</button>
              <button onClick={()=>{
                const key=settingConfirm.type==='wake'?'wakeTime':'sleepTime';
                if(activePat) clearPattern();
                setSettings(prev=>({...prev,[key]:settingConfirm.newTime}));
                setDayOverrides(prev=>{
                  const n={...prev};
                  if(n[date]){const d={...n[date]};delete d[key];if(!Object.keys(d).length)delete n[date];else n[date]=d;}
                  return n;
                });
                setSettingConfirm(null);
              }} className="w-full py-3.5 bg-[var(--c-primary)] rounded-2xl text-sm font-semibold text-white">{tr('changeAllDaysButton')}</button>
              <button onClick={()=>setSettingConfirm(null)} className="w-full py-2.5 text-sm text-gray-400 font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* ── Week Icon View ── */}

      {/* ── Calendar ── */}
      {calendarOpen&&(
        <CalendarPage date={date} tasks={tasks} customTabs={customTabs} onSelect={(d)=>{setDate(d);setWeekAnchor(d);setCalOp(false);}} onClose={()=>setCalOp(false)} weekStartsOn={weekStartsOn}/>
      )}

      {/* ── Search ── */}
      {searchOpen&&(
        <SearchPage tasks={tasks} onClose={()=>setSearchOpen(false)}
          onSelect={(t)=>{if(!t.isLater){setDate(t.date);setWeekAnchor(t.date);}setSearchOpen(false);}}/>
      )}
      {statsOpen&&(
        <StatsPage tasks={tasks} customTabs={customTabs} onClose={()=>setStatsOpen(false)}/>
      )}

      {/* ── Task Modal ── */}
      {modal.open&&(
        <TaskModal task={modal.task} currentDate={date} prefillTime={modal.prefillTime} prefillCategory={modal.prefillCategory} openIconSheet={!!modal.iconSheet}
          onSave={saveTasks} onUpdate={modal.task?updateTask:undefined}
          onRequestRecurringSave={modal.task?(data)=>setRecConfirm({task:modal.task!,data}):undefined}
          onDelete={modal.task?(scope)=>delTask(modal.task!.id,scope==='all'&&modal.task!.recurrence?modal.task!:undefined):undefined}
          onClose={closeModal} onBulkInput={()=>{closeModal();setSettingsInitSub('bulkInput');setSOp(true);}}
          onOpenTagSettings={()=>{closeModal();setSettingsInitSub('tags');setSOp(true);}}
          onOpenPro={()=>{setSettingsInitSub('premium');setSOp(true);}}
          globalTags={globalTags} customTabs={customTabs}
          notificationsEnabled={settings.notificationsEnabled??true}
          onEnableNotifications={()=>setSettings(s=>({...s,notificationsEnabled:true}))}
          isPremium={isPremium} atLocationLimit={activeLocationRegionCount>=MAX_MONITORED_REGIONS}
          onRequestLocationPermission={requestLocationWithDisclosure}
          suppressAutoFocus={showTour&&!modal.task}
          focusNameSignal={showTour&&!modal.task?tourFocusNameSignal:undefined}
          fillTestNameSignal={showTour&&!modal.task?tourFillTestNameSignal:undefined}
          editPanel={isDesktop&&!!modal.task}/>
      )}
      {showVoicePopup&&(
        <VoiceCapturePopup isPremium={isPremium} language={language}
          onProPrompt={()=>{setSettingsInitSub('premium');setSOp(true);}}
          onDone={(text)=>{
            setShowVoicePopup(false);
            if(text.trim()) addVoiceLaterTask(text.trim());
          }}/>
      )}

      {/* ── 経過確認フォローアップタスクの専用ビュー（時間指定した経過確認タスクをタップした時） ── */}
      {followUpViewTask&&(()=>{
        const src=tasks.find(x=>x.id===followUpViewTask.followUpSourceId);
        return (
          <div className="fixed inset-0 z-[150] bg-black/40 flex items-end justify-center lg:items-center" onClick={()=>setFollowUpViewTask(null)}>
            <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-8 shadow-2xl" onClick={e=>e.stopPropagation()}>
              <div className="flex items-center gap-1.5 mb-1">
                <AppIcons.link size={12} className="text-gray-400"/>
                <span className="text-xs font-semibold text-gray-400">{tr('followUpOriginalTaskLabel')}</span>
              </div>
              <p className="text-sm font-semibold text-gray-700 mb-4 truncate">{src?.name??'-'}</p>
              <p className="text-lg font-bold text-gray-900 mb-6 break-words">{followUpViewTask.name}</p>
              {followUpViewTask.completed ? (
                <div className="w-full py-3.5 rounded-2xl bg-gray-100 text-gray-400 text-[15px] font-semibold text-center">
                  {tr('doneSectionLabel')}
                </div>
              ) : (
                <button onClick={()=>{toggle(followUpViewTask.id);setFollowUpViewTask(null);}}
                  className="w-full py-3.5 rounded-2xl bg-[var(--c-primary)] text-white text-[15px] font-semibold">
                  {tr('multiSelectCompleteButton')}
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* ── 位置情報の事前説明（バックグラウンド位置情報をリクエストする全箇所で共通） ── */}
      {locationDisclosure&&(
        <div className="fixed inset-0 z-[210] bg-black/40 flex items-end justify-center lg:items-center"
          onClick={()=>{ const d=locationDisclosure; setLocationDisclosure(null); d.resolve(false); }}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-8 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex justify-center mb-4">
              <div className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center">
                <AppIcons.location size={26} className="text-[var(--c-primary)]"/>
              </div>
            </div>
            <p className="text-center text-[17px] font-bold text-gray-900 mb-2">{tr('locationDisclosureTitle')}</p>
            <p className="text-center text-sm text-gray-500 mb-6 leading-relaxed">{tr('locationDisclosureBody')}</p>
            <button onClick={async()=>{
                const d=locationDisclosure; setLocationDisclosure(null);
                const ok=await ensureGeofencePermission(d.source);
                d.resolve(ok);
              }}
              className="w-full py-3.5 rounded-2xl bg-[var(--c-primary)] text-white text-[15px] font-semibold mb-2">
              {tr('locationDisclosureAgree')}
            </button>
            <button onClick={()=>{ const d=locationDisclosure; setLocationDisclosure(null); d.resolve(false); }}
              className="w-full py-3 text-sm text-gray-400 font-semibold">
              {tr('cancelButton')}
            </button>
          </div>
        </div>
      )}

      {/* ── Settings Screen ── */}
      {settingsOpen&&(
        <SettingsScreen settings={settings} onSettings={setSettings} onClose={()=>setSOp(false)} globalTags={globalTags} onGlobalTags={setGlobalTags} customTabs={customTabs} onCustomTabs={setCustomTabs} onDeleteTabTasks={(tabId)=>setTasks(prev=>prev.filter(t=>t.category!==tabId))} onDeleteTag={(tagName)=>{setGlobalTags(prev=>prev.filter(t=>t.name!==tagName));setTasks(prev=>prev.map(t=>({...t,tags:(t.tags??[]).filter(n=>n!==tagName)})));}} onRenameTag={(oldName,newName,newColor)=>{setGlobalTags(prev=>prev.map(t=>t.name===oldName?{name:newName,color:newColor}:t));setTasks(prev=>prev.map(t=>({...t,tags:(t.tags??[]).map(n=>n===oldName?newName:n)})));}} shopNotifSettings={shopNotifSettings} onShopNotifSettings={setShopNotifSettings} shopLocations={shopLocations} onShopLocations={setShopLocations} forgetAlerts={forgetAlerts} onForgetAlerts={setForgetAlerts} cloudUser={cloudUser} migrationStatus={migrationStatus} isPremium={isPremium} onGoogleSignIn={handleGoogleSignIn} onAppleSignIn={handleAppleSignIn} onSignOut={handleSignOut} onDeleteAccount={handleDeleteAccount} onBulkAdd={bulkAddTasks} bulkHistory={bulkHistory} onBulkHistoryDelete={bulkHistoryDelete} onBulkHistoryEdit={bulkHistoryEdit} lifePatterns={lifePatterns} onLifePatterns={setLifePatterns} patternOverrides={patternOverrides} onApplyPattern={applyPattern} initialSub={settingsInitSub} tasks={tasks} onEditTask={(t)=>{setSOp(false);openEdit(t);}} isDesktop={isDesktop} onRequestLocationPermission={requestLocationWithDisclosure} announcements={announcements} hasUnreadAnnouncements={announcementsUnread} onViewAnnouncements={markAnnouncementsRead}/>
      )}

      {/* ── Tab filter bottom sheet ── */}
      {showTabFilter&&(
        <div className="fixed inset-0 z-[200] bg-black/40 flex items-end justify-center lg:items-center" onClick={()=>setShowTabFilter(false)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-5 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <p className="text-base font-bold text-gray-900">{tr('tabFilterTitle')}</p>
              {tabFilter.length>0&&(
                <button onClick={()=>setTabFilter([])} className="text-sm font-medium" style={{color:'var(--c-primary)'}}>{tr('showAllButton')}</button>
              )}
            </div>
            {customTabs.length===0?(
              <p className="text-sm text-gray-400 text-center py-4">{tr('noTabsCreatedYet')}</p>
            ):(
              <div className="space-y-1">
                {customTabs.map(tab=>{
                  const excluded=tabFilter.includes(tab.id);
                  const checked=!excluded;
                  return(
                    <button key={tab.id} onClick={()=>setTabFilter(prev=>excluded?prev.filter(id=>id!==tab.id):[...prev,tab.id])}
                      className="w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl active:bg-gray-50">
                      <div className={`w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 ${checked?'border-[var(--c-primary)] bg-[var(--c-primary)]':'border-gray-300'}`}>
                        {checked&&<span className="block w-2 h-2 rounded-sm bg-white"/>}
                      </div>
                      <span className={`text-[15px] font-medium ${checked?'text-gray-900':'text-gray-400'}`}>{tab.name}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <button onClick={()=>setShowTabFilter(false)}
              className="mt-5 w-full py-3.5 rounded-2xl text-[15px] font-semibold"
              style={{background:'var(--c-primary)',color:'white'}}>
              {tr('taskModalDone')}
            </button>
          </div>
        </div>
      )}

      {/* ── Recurrence edit confirm ── */}
      {pendingDragMove&&(
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>setPendingDragMove(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-1">{tr('recurringMoveTitle')}</p>
            <p className="text-sm text-gray-500 mb-6">{tr('recurringMoveConfirmBody').replace('{name}',()=>pendingDragMove.task.name).replace('{time}',()=>pendingDragMove.time)}</p>
            <div className="space-y-3">
              <button onClick={()=>{
                const {task:orig,time}=pendingDragMove;
                setTasks(prev=>prev.map(tk=>tk.id===orig.id?{...tk,startTime:time,seriesId:uid()}:tk));
                setPendingDragMove(null);
              }} className="w-full py-3.5 bg-gray-100 rounded-2xl text-sm font-semibold text-gray-900">{tr('thisOccurrenceOnlyButton')}</button>
              <button onClick={()=>{
                const {task:orig,time}=pendingDragMove;
                const sid=orig.seriesId??uid();
                setTasks(prev=>prev.map(tk=>
                  sameRecurringSeries(tk,orig)?{...tk,startTime:time,seriesId:sid}:tk
                ));
                setPendingDragMove(null);
              }} className="w-full py-3.5 bg-[var(--c-primary)] rounded-2xl text-sm font-semibold text-white">{tr('allOccurrencesButton')}</button>
              <button onClick={()=>setPendingDragMove(null)}
                className="w-full py-2.5 text-sm text-gray-400 font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}
      {pendingDragDelete&&(
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>setPendingDragDelete(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-1">{tr('deleteTaskConfirmTitle')}</p>
            <p className="text-sm text-gray-500 mb-6">{tr('recurringEditConfirmBody').replace('{name}',()=>pendingDragDelete.name)}</p>
            <div className="space-y-3">
              <button onClick={()=>{delTask(pendingDragDelete.id);setPendingDragDelete(null);}}
                className="w-full py-3.5 bg-gray-100 rounded-2xl text-sm font-semibold text-gray-900">{tr('deleteThisOccurrenceButton')}</button>
              <button onClick={()=>{delTask(pendingDragDelete.id,pendingDragDelete);setPendingDragDelete(null);}}
                className="w-full py-3.5 bg-[#D97A7A] rounded-2xl text-sm font-semibold text-white">{tr('deleteAllOccurrencesButton')}</button>
              <button onClick={()=>setPendingDragDelete(null)}
                className="w-full py-2.5 text-sm text-gray-400 font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}
      {recConfirm&&(
        <div className="fixed inset-0 z-[200] bg-black/50 flex items-end justify-center lg:items-center" onClick={()=>setRecConfirm(null)}>
          <div className="bg-white w-full max-w-md rounded-t-3xl lg:rounded-b-3xl px-5 pt-6 pb-10 shadow-2xl" onClick={e=>e.stopPropagation()}>
            <p className="text-base font-bold text-gray-900 mb-1">{tr('recurringEditTitle')}</p>
            <p className="text-sm text-gray-500 mb-6">{tr('recurringEditConfirmBody').replace('{name}',()=>recConfirm.task.name)}</p>
            <div className="space-y-3">
              <button onClick={()=>finalizeRecurringEdit('one')}
                className="w-full py-3.5 bg-gray-100 rounded-2xl text-sm font-semibold text-gray-900">{tr('thisOccurrenceOnlyButton')}</button>
              <button onClick={()=>finalizeRecurringEdit('all')}
                className="w-full py-3.5 bg-[var(--c-primary)] rounded-2xl text-sm font-semibold text-white">{tr('allOccurrencesButton')}</button>
              <button onClick={()=>setRecConfirm(null)}
                className="w-full py-2.5 text-sm text-gray-400 font-semibold">{tr('cancelButton')}</button>
            </div>
          </div>
        </div>
      )}

      {appProPrompt&&<ProGateSheet onClose={()=>setAppProPrompt(false)} onView={()=>{setAppProPrompt(false);setSettingsInitSub('premium');setSOp(true);}} feature={tr('proFeatureWakeSleepColor')}/>}

      {showWakeSleepPrompt&&(
        <div className="fixed inset-0 z-[210] flex items-end justify-center lg:items-center">
          <div className="absolute inset-0 bg-black/40" onClick={dismissWakeSleepPrompt}/>
          <div className="relative bg-white rounded-t-3xl lg:rounded-b-3xl w-full max-w-md px-6 pt-7 pb-10 shadow-2xl">
            <div className="flex justify-center mb-4">
              <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{background:'rgba(217,163,178,0.12)'}}>
                <AppIcons.wake size={32} className="text-[var(--c-primary)]"/>
              </div>
            </div>
            <p className="text-lg font-bold text-gray-900 text-center mb-2">{tr('wakeSleepSetupTitle')}</p>
            <p className="text-sm text-gray-500 text-center mb-6 leading-relaxed">{tr('wakeSleepSetupBody')}</p>
            <div className="flex items-center justify-center gap-3 mb-7">
              <input type="time" value={wsPromptWake} onChange={e=>setWsPromptWake(e.target.value)}
                className="border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
              <span className="text-gray-300 text-sm">〜</span>
              <input type="time" value={wsPromptSleep} onChange={e=>setWsPromptSleep(e.target.value)}
                className="border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50"/>
            </div>
            <button onClick={confirmWakeSleepPrompt}
              className="w-full py-3.5 rounded-2xl text-[15px] font-bold text-white mb-3"
              style={{background:'var(--c-primary)'}}>{tr('taskLocationConfirmButton')}</button>
            <button onClick={dismissWakeSleepPrompt}
              className="w-full py-2.5 text-sm font-medium text-gray-400">{tr('laterButton')}</button>
          </div>
        </div>
      )}

      {/* ── 新機能のお知らせ（既存ユーザーがアップデート後に初めて開いた時、未読の1件だけ表示） ── */}
      {activeAnnouncement&&(
        <div className="fixed inset-0 z-[210] flex items-end justify-center lg:items-center">
          <div className="absolute inset-0 bg-black/40" onClick={dismissAnnouncement}/>
          <div className="relative bg-white rounded-t-3xl lg:rounded-b-3xl w-full max-w-md px-6 pt-7 pb-10 shadow-2xl">
            <div className="flex justify-center mb-4">
              <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{background:'rgba(217,163,178,0.12)'}}>
                <AppIcons.sparkle size={32} className="text-[var(--c-primary)]"/>
              </div>
            </div>
            <p className="text-lg font-bold text-gray-900 text-center mb-2">{tr(activeAnnouncement.title)}</p>
            <p className="text-sm text-gray-500 text-center mb-7 leading-relaxed">{tr(activeAnnouncement.body)}</p>
            <button onClick={handleAnnouncementCta}
              className="w-full py-3.5 rounded-2xl text-[15px] font-bold text-white mb-3"
              style={{background:'var(--c-primary)'}}>{tr(activeAnnouncement.cta)}</button>
            <button onClick={dismissAnnouncement}
              className="w-full py-2.5 text-sm font-medium text-gray-400">{tr('laterButton')}</button>
          </div>
        </div>
      )}

      {/* ── ウェルカム画面（初回起動時、プロダクトツアーの前） ── */}
      {showWelcome&&(
        <Welcome
          isDesktop={isDesktop}
          onStartTour={()=>{
            setShowWelcome(false);
            setShowTour(true);
            logAnalyticsEvent('product_tour_started');
          }}
          onLater={()=>{
            setShowWelcome(false);
            localStorage.setItem(TOUR_COMPLETED_KEY,'1');
            logAnalyticsEvent('product_tour_skipped');
            maybeShowNotifPrompt();
          }}/>
      )}

      {/* ── プロダクトツアー ── */}
      {showTour&&!settingsOpen&&!calendarOpen&&!searchOpen&&!statsOpen&&!showShortcutsHelp&&(
        <ProductTour gestureSignal={tourDragSignal} modalOpen={modal.open} taskSavedSignal={tourTaskSavedSignal}
          isDragging={!!dragTask}
          onEnterLaterNameStep={onEnterLaterNameStep}
          onSkipLaterName={()=>setTourFillTestNameSignal(n=>n+1)}
          onFinish={(skipped)=>{
            localStorage.setItem(TOUR_COMPLETED_KEY,'1');
            setShowTour(false);
            logAnalyticsEvent(skipped?'product_tour_skipped':'product_tour_completed');
            maybeShowNotifPrompt();
          }}/>
      )}

      {/* ── おすすめ機能カード ── */}
      {activeRecommendation&&!showTour&&!modal.open&&!settingsOpen&&!calendarOpen&&!searchOpen&&!statsOpen&&!showShortcutsHelp&&(()=>{
        const def=RECOMMENDATION_DEFS.find(d=>d.id===activeRecommendation);
        if(!def) return null;
        return (
          <div className="fixed left-0 right-0 z-40 max-w-md mx-auto px-4" style={{bottom:'calc(7.5rem + env(safe-area-inset-bottom))'}}>
            <div className="bg-white rounded-2xl px-4 py-3.5 flex items-start gap-3" style={{boxShadow:'0 8px 24px rgba(0,0,0,0.14)',border:'1px solid rgba(0,0,0,0.05)'}}>
              <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0" style={{background:'rgba(217,163,178,0.14)'}}>
                <AppIcons.sparkle size={18} className="text-[var(--c-primary)]"/>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-bold text-gray-800">{tr(def.title)}</p>
                <p className="text-xs text-gray-400 mt-0.5 leading-relaxed">{tr(def.body)}</p>
                <div className="flex items-center gap-3 mt-2.5">
                  <button onClick={useRecommendation}
                    className="text-xs font-bold text-white px-3.5 py-1.5 rounded-xl"
                    style={{background:'var(--c-primary)'}}>{tr(def.cta)}</button>
                  <button onClick={dismissRecommendation} className="text-xs font-medium text-gray-400">{tr('recommendDismiss')}</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Morning check popup ── */}
      {morningTasks&&(
        <MorningCheckModal
          tasks={morningTasks}
          selected={morningSelected}
          onToggle={id=>setMorningSel(prev=>{const s=new Set(prev);s.has(id)?s.delete(id):s.add(id);return s;})}
          onSelectAll={()=>setMorningSel(prev=>prev.size===morningTasks.length?new Set():new Set(morningTasks.map(t=>t.id)))}
          onAction={handleMorningAction}
          onSnooze={handleMorningSnooze}
          onClose={handleMorningClose}
        />
      )}
    </div>
  );
}
