/**
 * 下单页（子女代下单 / 子女为自己下单 / 老人自助下单）。
 * 三种模式：
 *   1) 为长辈下单（默认）：需选择已绑定长辈、勾选已告知老人；
 *   2) 为自己下单（子女）：隐藏长辈选择与告知勾选，elderId 省略由服务端回填；
 *   3) mode=elder（老人自助）：隐藏 Tab 与复杂参数，固定为自己下单、老人自付。
 *
 * 关键约束：
 * 1) 「已告知老人」未勾选时提交按钮禁用（M-13/G-22），仅代下单模式适用；
 * 2) 立即/预约切换，预约需未来且 ≤30 天，预约费默认 0、上限 20 明示（M-18/G-32/G-36）；
 * 3) 出价相对参考价 ±5%，超出必须填写理由并提示进入审核（M-14/G-21）；
 * 4) 老人自助模式隐藏出价/时长/备注，按参考价自动下单并由老人支付。
 *
 * @rule M-13 代下单必须确认已告知老人
 * @rule M-14 出价 ±5%
 * @rule M-18 预约时间与费用明示
 * @rule G-22 notifiedElder=true 才能提交
 * @rule G-21 超出 ±5% 带 priceChangeReason 进审核
 * @rule G-32 预约需在未来且不超过 30 天
 * @rule G-36 预约费默认 0、上限 20
 */
import { ensureRole, getRole, ROLE } from '../../utils/auth.js';
import { listBindings } from '../../services/elder.js';
import { createOrder, getOrder } from '../../services/order.js';
import { ORDER_CATEGORY } from '../../utils/contracts/enums.js';
import {
  bidRange,
  isOutOfBidRange,
  formatClock,
  formatDay,
  roundMoney,
} from '../../utils/format.js';

const MAX_SCHEDULE_DAYS = 30;
const APPOINTMENT_FEE_MAX = 20;
// 与服务端 DEFAULT_PRICING 对齐：baseFee 20 + minuteFee 1 × 时长，仅用于下单前展示。
const BASE_FEE = 20;
const MINUTE_FEE = 1;
const DURATIONS = [30, 60, 90, 120, 180];

function referencePrice(minutes) {
  return roundMoney(BASE_FEE + Number(minutes || 0) * MINUTE_FEE);
}
const DURATION_LABELS = DURATIONS.map((item) => item + ' 分钟');

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function dateText(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

function combineDateTime(dateValue, timeValue) {
  if (!dateValue || !timeValue) return 0;
  const dateParts = String(dateValue).split('-').map(Number);
  const timeParts = String(timeValue).split(':').map(Number);
  if (dateParts.length !== 3 || timeParts.length !== 2) return 0;
  const date = new Date(
    dateParts[0],
    dateParts[1] - 1,
    dateParts[2],
    timeParts[0],
    timeParts[1],
    0,
    0
  );
  return date.getTime();
}

Page({
  data: {
    isReschedule: false,
    rescheduleOrderId: '',

    // 下单模式：elder=为长辈下单，self=为自己下单；elderMode 为老人自助入口
    elderMode: false,
    hideTabs: false,
    orderMode: 'elder',
    selfOrder: false,

    elders: [],
    eldersLoaded: false,
    elderIndex: 0,
    elderName: '',
    categories: ORDER_CATEGORY,
    categoryIndex: 0,
    serviceTask: '',

    scheduleType: 'IMMEDIATE',
    minDate: '',
    maxDate: '',
    date: '',
    time: '09:00',
    durations: DURATION_LABELS,
    durationIndex: 1,
    durationMinutes: 60,
    endTimeText: '',

    appointmentFee: '0',
    feeMax: APPOINTMENT_FEE_MAX,

    priceRef: 0,
    priceRefText: '0.00',
    bidValue: 0,
    bidMin: '0.00',
    bidMax: '0.00',
    bidOutOfRange: false,
    bidReason: '',
    quoteLoading: false,

    notifiedElder: false,
    note: '',
    submitting: false,
    loadingElders: true,
  },

  onLoad(options) {
    const elderMode = options.mode === 'elder';
    // 老人自助入口只允许 ELDER；其余入口仍限子女
    if (!ensureRole(elderMode ? [ROLE.ELDER] : [ROLE.CHILD])) return;
    if (elderMode) {
      wx.setNavigationBarTitle({ title: '找人帮忙' });
    }

    const today = new Date();
    const maxDate = new Date(today.getTime() + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000);
    const defaultDate = new Date(today.getTime() + 24 * 60 * 60 * 1000);

    this.setData({
      minDate: dateText(today),
      maxDate: dateText(maxDate),
      date: dateText(defaultDate),
      isReschedule: !!options.orderId,
      rescheduleOrderId: options.orderId || '',
      elderMode,
      hideTabs: elderMode,
      selfOrder: elderMode,
      orderMode: elderMode ? 'self' : 'elder',
    });

    if (options.orderId) {
      this.loadForReschedule(options.orderId);
    } else {
      if (!elderMode) {
        this.loadElders();
      }
      this.refreshQuote();
    }
  },

  onShow() {
    // 从长辈列表 / 绑定页返回后刷新列表
    if (this.data.isReschedule || this.data.selfOrder) return;
    this.loadElders();
  },

  async loadElders() {
    this.setData({ loadingElders: true });
    try {
      const list = await listBindings();
      const elders = (list || []).map((item) => ({
        id: item.elderId || item.id,
        name: item.elderName || item.name || item.elderId || '老人',
      }));
      this.setData({
        elders,
        eldersLoaded: true,
        elderIndex: 0,
        elderName: elders.length ? elders[0].name : '',
        loadingElders: false,
      });
      if (!elders.length) {
        this.guideBindElder();
      }
    } catch (err) {
      this.setData({ elders: [], eldersLoaded: true, loadingElders: false });
    }
  },

  /**
   * 无绑定长辈拦截：为长辈下单必须先绑定，统一收敛到「我的长辈」列表页。
   * 同一页面实例只提示一次，避免返回后反复弹窗。
   */
  guideBindElder() {
    if (this._bindGuideShown || this.data.selfOrder || this.data.isReschedule) return;
    this._bindGuideShown = true;
    wx.showModal({
      title: '提示',
      content: '您还未绑定长辈，请先前往绑定',
      showCancel: false,
      confirmText: '去绑定',
      success: () => {
        wx.navigateTo({ url: '/pages/elder-list/index' });
      },
    });
  },

  async loadForReschedule(orderId) {
    try {
      const order = await getOrder(orderId);
      if (!order) return;
      const start = Number(order.scheduledStartTime) || 0;
      const duration =
        order.scheduledStartTime && order.scheduledEndTime
          ? Math.round((order.scheduledEndTime - order.scheduledStartTime) / 60000)
          : 60;
      const durationIndex = Math.max(0, DURATIONS.indexOf(duration));
      this.setData({
        categoryIndex: Math.max(0, ORDER_CATEGORY.indexOf(order.category)),
        scheduleType: 'SCHEDULED',
        date: start ? formatDay(start) : this.data.date,
        time: start ? formatClock(start) : this.data.time,
        durationIndex,
        durationMinutes: DURATIONS[durationIndex],
        priceRef: order.priceRef || 0,
        bidValue: order.priceFinal || order.priceRef || 0,
        loadingElders: false,
      });
      this.refreshEndTime();
    } catch (err) {
      wx.showToast({ title: '订单信息加载失败', icon: 'none' });
    }
  },

  /** Tab：为长辈下单 / 为自己下单 */
  onOrderMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.orderMode) return;
    const selfOrder = mode === 'self';
    this.setData({
      orderMode: mode,
      selfOrder,
    });
    if (!selfOrder && !this.data.eldersLoaded) {
      this.loadElders();
    }
    this.refreshQuote();
  },

  onElderChange(e) {
    const elderIndex = Number(e.detail.value);
    const elder = this.data.elders[elderIndex] || {};
    this.setData({ elderIndex, elderName: elder.name || '' });
  },

  /** 服务类别：大按钮网格，老人端使用更大字号 */
  onCategoryTap(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index)) return;
    this.setData({ categoryIndex: index });
    this.refreshQuote();
  },

  onServiceTaskInput(e) {
    this.setData({ serviceTask: e.detail.value });
  },

  onDurationChange(e) {
    const index = Number(e.detail.value);
    this.setData({
      durationIndex: index,
      durationMinutes: DURATIONS[index],
    });
    this.refreshEndTime();
    this.refreshQuote();
  },

  onScheduleType(e) {
    const value = e.currentTarget.dataset.value;
    this.setData({ scheduleType: value });
    this.refreshEndTime();
  },

  onDateChange(e) {
    this.setData({ date: e.detail.value });
    this.refreshEndTime();
  },

  onTimeChange(e) {
    this.setData({ time: e.detail.value });
    this.refreshEndTime();
  },

  refreshEndTime() {
    if (this.data.scheduleType !== 'SCHEDULED') {
      this.setData({ endTimeText: '' });
      return;
    }
    const start = combineDateTime(this.data.date, this.data.time);
    if (!start) {
      this.setData({ endTimeText: '' });
      return;
    }
    const end = start + this.data.durationMinutes * 60 * 1000;
    this.setData({ endTimeText: formatClock(end) });
  },

  refreshQuote() {
    // 后端没有独立的 quote 接口；下单前按服务端同一公式本地展示参考价。
    const priceRef = referencePrice(this.data.durationMinutes);
    const range = bidRange(priceRef);
    this.setData({
      priceRef,
      priceRefText: priceRef.toFixed(2),
      bidValue: priceRef,
      bidMin: range.min.toFixed(2),
      bidMax: range.max.toFixed(2),
      bidOutOfRange: false,
      bidReason: '',
      quoteLoading: false,
    });
  },

  onFeeInput(e) {
    this.setData({ appointmentFee: e.detail.value });
  },

  onBidChange(e) {
    const value = roundMoney(e.detail.value);
    const outOfRange = isOutOfBidRange(value, this.data.priceRef);
    this.setData({ bidValue: value, bidOutOfRange: outOfRange });
    if (!outOfRange) {
      // 回到范围内时清空理由，避免把上一笔理由带入。
      this.setData({ bidReason: '' });
    }
  },

  onBidReasonInput(e) {
    this.setData({ bidReason: e.detail.value });
  },

  onNotifyChange(e) {
    const values = e.detail.value || [];
    this.setData({ notifiedElder: values.indexOf('yes') !== -1 });
  },

  onNoteInput(e) {
    this.setData({ note: e.detail.value });
  },

  /** 校验预约时间：必须晚于当前时间且在 30 天内（G-32）。 */
  validateSchedule() {
    const start = combineDateTime(this.data.date, this.data.time);
    if (!start) return { error: '请选择预约日期和时间' };
    if (start <= Date.now()) {
      // 为什么拦截：预约开始时间必须严格在未来，否则定时任务无法转派单池。
      return { error: '预约时间必须晚于当前时间' };
    }
    if (start - Date.now() > MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
      return { error: '最多只能预约 30 天内的服务' };
    }
    return {
      start,
      end: start + this.data.durationMinutes * 60 * 1000,
    };
  },

  async onSubmit() {
    if (this.data.submitting) return;

    if (this.data.isReschedule) {
      this.submitReschedule();
      return;
    }

    const selfOrder = this.data.selfOrder;
    const elderRole = getRole() === ROLE.ELDER;

    // 代下单：必须已绑定长辈并勾选「已告知老人」（G-22/M-13）
    if (!selfOrder) {
      if (!this.data.elders.length) {
        wx.showToast({ title: '请先绑定长辈', icon: 'none' });
        return;
      }
      if (!this.data.notifiedElder) {
        wx.showToast({ title: '请先勾选「已告知老人」', icon: 'none' });
        return;
      }
    }

    const elder = this.data.elders[this.data.elderIndex] || {};
    const category = this.data.categories[this.data.categoryIndex];

    let schedule = null;
    let appointmentFee = 0;
    if (this.data.scheduleType === 'SCHEDULED') {
      const result = this.validateSchedule();
      if (result.error) {
        wx.showToast({ title: result.error, icon: 'none' });
        return;
      }
      schedule = result;
      // 老人自助模式简化流程，不展示预约费
      if (!this.data.elderMode) {
        appointmentFee = Number(this.data.appointmentFee || 0);
        // 为什么拦截：预约费默认 0、上限 20，超出不允许提交（G-36）。
        if (!Number.isFinite(appointmentFee) || appointmentFee < 0 || appointmentFee > APPOINTMENT_FEE_MAX) {
          wx.showToast({ title: '预约服务费需在 0 ~ 20 元之间', icon: 'none' });
          return;
        }
      }
    }

    const bidValue = roundMoney(this.data.bidValue);
    if (!Number.isFinite(bidValue) || bidValue <= 0) {
      wx.showToast({ title: '请填写有效出价', icon: 'none' });
      return;
    }

    const outOfRange = isOutOfBidRange(bidValue, this.data.priceRef);
    const reason = String(this.data.bidReason || '').trim();
    // 为什么拦截：超出参考价 ±5% 必须说明理由，服务端据此进入审核（G-21/M-14）。
    if (!this.data.elderMode && outOfRange && !reason) {
      wx.showToast({ title: '超出参考价 ±5%，请填写调价理由', icon: 'none' });
      this.setData({ bidOutOfRange: true });
      return;
    }

    // 严格对齐后端 createOrderSchema（.strict()），未知字段会被 400 拒绝。
    const payload = {
      category,
      categoryConfidence: 1,
      serviceTask: String(this.data.serviceTask || '').trim() || undefined,
      estimatedMinutes: this.data.durationMinutes,
      difficulty: 1,
      distanceKm: 0,
      // 老人自助 → 老人支付；子女两种模式均子女支付
      paidBy: elderRole ? 'ELDER' : 'CHILD',
      scheduleType: this.data.scheduleType,
      priceFinal: bidValue,
    };

    if (!selfOrder) {
      payload.elderId = elder.id;
      payload.notifiedElder = true;
    }
    if (!this.data.elderMode) {
      const note = String(this.data.note || '').trim();
      if (note) payload.childNote = note;
    }
    if (schedule) {
      payload.scheduledStartTime = schedule.start;
      payload.scheduledEndTime = schedule.end;
      payload.appointmentFee = appointmentFee;
    }
    if (!this.data.elderMode && outOfRange) {
      payload.priceReason = reason;
    }

    this.setData({ submitting: true });
    wx.showLoading({ title: '提交中', mask: true });
    try {
      const order = await createOrder(payload);
      wx.hideLoading();
      const orderId = order && (order.id || order.orderId);
      if (!orderId) {
        wx.showToast({ title: '下单成功但缺少订单号，请到订单列表查看', icon: 'none' });
        return;
      }
      // 支付在独立页面完成，成功/取消都以服务端状态为准（M-06）。
      wx.redirectTo({
        url: '/pages/pay/index?orderId=' + encodeURIComponent(orderId) + '&autoPay=1',
      });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({
        title: (err && err.message) || '下单失败，请重试',
        icon: 'none',
      });
    } finally {
      this.setData({ submitting: false });
    }
  },

  async submitReschedule() {
    // 后端暂未提供改约接口，避免调用不存在的 /orders/:id/reschedule。
    wx.showToast({ title: '改约功能暂未开放', icon: 'none' });
  },
});
