/**
 * 展示格式化与业务计算工具（无副作用，可被页面/组件复用）。
 * 时间统一使用 UTC epoch 毫秒（G-09），展示时转本地时区。
 *
 * @rule G-09 时间字段统一 UTC 毫秒
 * @rule G-21 出价相对参考价 ±5%
 * @rule M-17 状态时间线
 */
import {
  ORDER_STATUS,
  ORDER_CATEGORY,
  SCHEDULE_STATUS,
  COMPLETION_TYPE,
  PAID_BY,
} from './contracts/enums.js';

export { ORDER_STATUS, ORDER_CATEGORY, SCHEDULE_STATUS, COMPLETION_TYPE, PAID_BY };

/** 正常履约主链路（M-17），不包含支付与终态。 */
export const FULFILLMENT_FLOW = [
  'PENDING_ACCEPT',
  'ACCEPTED',
  'DEPARTED',
  'ARRIVED',
  'IN_SERVICE',
  'PENDING_CONFIRM',
  'COMPLETED',
];

/** 异常/争议需单独标识，不混入主链路。 */
export const ABNORMAL_STATUS = ['CANCELLED', 'EXCEPTION', 'DISPUTED'];

export const STATUS_LABEL = {
  PENDING_PAY: '待支付',
  PENDING_ACCEPT: '待接单',
  ACCEPTED: '已接单',
  DEPARTED: '已出发',
  ARRIVED: '已到达',
  IN_SERVICE: '服务中',
  PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  EXCEPTION: '异常处理中',
  DISPUTED: '有争议',
};

export const STATUS_TONE = {
  PENDING_PAY: 'warn',
  PENDING_ACCEPT: 'info',
  ACCEPTED: 'info',
  DEPARTED: 'info',
  ARRIVED: 'info',
  IN_SERVICE: 'info',
  PENDING_CONFIRM: 'warn',
  COMPLETED: 'ok',
  CANCELLED: 'muted',
  EXCEPTION: 'danger',
  DISPUTED: 'danger',
};

export const COMPLETION_LABEL = {
  MEDICAL: '陪诊类',
  ERRAND: '跑腿类',
};

export const PAID_BY_LABEL = {
  ELDER: '老人自付',
  CHILD: '子女支付',
  OTHER: '其他支付',
};

export function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

export function toDate(value) {
  if (!value) return null;
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** YYYY-MM-DD HH:mm */
export function formatTime(value) {
  const date = toDate(value);
  if (!date) return '';
  return (
    date.getFullYear() +
    '-' +
    pad2(date.getMonth() + 1) +
    '-' +
    pad2(date.getDate()) +
    ' ' +
    pad2(date.getHours()) +
    ':' +
    pad2(date.getMinutes())
  );
}

/** YYYY-MM-DD */
export function formatDay(value) {
  const date = toDate(value);
  if (!date) return '';
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** HH:mm */
export function formatClock(value) {
  const date = toDate(value);
  if (!date) return '';
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

export function formatPrice(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '¥0.00';
  return '¥' + num.toFixed(2);
}

export function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** 倒计时：>1 天显示「x天 hh:mm」，否则「hh:mm:ss」，已过期显示「已结束」。 */
export function formatCountdown(milliseconds) {
  const ms = Number(milliseconds);
  if (!Number.isFinite(ms) || ms <= 0) return '已结束';
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return days + '天 ' + pad2(hours) + ':' + pad2(minutes);
  return pad2(hours) + ':' + pad2(minutes) + ':' + pad2(seconds);
}

/**
 * 出价区间：参考价 ±5%（G-21）。
 * @param {number} priceRef
 * @param {number} ratio 默认 0.05
 * @returns {{min:number,max:number}}
 */
export function bidRange(priceRef, ratio) {
  const ref = Number(priceRef) || 0;
  const r = Number.isFinite(ratio) ? ratio : 0.05;
  return {
    min: roundMoney(ref * (1 - r)),
    max: roundMoney(ref * (1 + r)),
  };
}

export function isOutOfBidRange(value, priceRef, ratio) {
  const { min, max } = bidRange(priceRef, ratio);
  const num = Number(value);
  if (!Number.isFinite(num)) return true;
  return num < min - 0.001 || num > max + 0.001;
}

export function statusLabel(status) {
  return STATUS_LABEL[status] || status || '';
}

export function statusTone(status) {
  return STATUS_TONE[status] || 'info';
}

export function isAbnormalStatus(status) {
  return ABNORMAL_STATUS.indexOf(status) !== -1;
}

export function completionTypeLabel(type) {
  return COMPLETION_LABEL[type] || '';
}

export function paidByLabel(paidBy) {
  return PAID_BY_LABEL[paidBy] || '';
}

/** 预约开始前 2h 为免费取消截止点（G-35）。 */
export function cancelDeadline(startTime) {
  const start = Number(startTime);
  if (!Number.isFinite(start) || start <= 0) return 0;
  return start - 2 * 60 * 60 * 1000;
}

/**
 * 构造状态时间线节点。
 * @param {string} status 当前订单状态
 * @param {Array<{status:string, at:number}>} events 服务端返回的状态事件
 */
export function buildTimeline(status, events) {
  const timeMap = {};
  (events || []).forEach((item) => {
    if (item && item.status && !timeMap[item.status]) {
      timeMap[item.status] = item.at || item.timestamp || item.createdAt || 0;
    }
  });

  const abnormal = isAbnormalStatus(status);
  const currentIndex = FULFILLMENT_FLOW.indexOf(status);

  return FULFILLMENT_FLOW.map((key, index) => {
    let state = 'todo';
    if (abnormal) {
      // 异常/争议没有顺序可推断，只按真实事件回填已完成节点。
      state = timeMap[key] ? 'done' : 'todo';
    } else if (currentIndex >= 0 && index < currentIndex) {
      state = 'done';
    } else if (index === currentIndex) {
      state = 'current';
    }
    return {
      key,
      label: STATUS_LABEL[key] || key,
      state,
      timeText: timeMap[key] ? formatTime(timeMap[key]) : '',
    };
  });
}
