/**
 * 订单详情（子女端 / 老人端只读）。
 * 关键点：
 * 1) 状态时间线 + 异常/争议单独标识（M-17）；
 * 2) 预约单展示预约时间、提醒状态、取消截止倒计时、改约/取消入口（M-19）；
 * 3) 语音入口在老人授权开启时展示，关闭后整块隐藏（M-12/M-03/G-18）；
 * 4) 分类型完成留证展示 + 子女确认/提异议（M-15）；
 * 5) 位置只做离散展示，不画连续轨迹（M-08）。
 *
 * @rule M-17 状态时间线
 * @rule M-19 预约单信息与操作入口
 * @rule M-12 未授权隐藏语音入口
 * @rule M-03 语音授权默认开启，可关闭
 * @rule G-18 未授权不返回语音/ASR
 * @rule M-15 分类型留证与确认/异议
 * @rule M-08 离散位置展示
 * @rule M-11 订阅失败站内兜底
 */
import { ensureRole, getRole, ROLE } from '../../utils/auth.js';
import {
  getOrder,
  cancelOrder,
  confirmOrder,
  disputeOrder,
  getVoice,
} from '../../services/order.js';
import {
  cancelDeadline,
  completionTypeLabel,
  formatClock,
  formatCountdown,
  formatPrice,
  formatTime,
  paidByLabel,
  statusLabel,
  statusTone,
} from '../../utils/format.js';
import { requestOrderUpdates } from '../../utils/notify.js';

const LOCATION_STAGE = {
  DEPARTED: '服务人员已出发',
  ARRIVED: '服务人员已到达',
  IN_SERVICE: '服务进行中',
};

Page({
  data: {
    id: '',
    role: '',
    isElder: false,
    loading: true,
    view: {},
    timelineEvents: [],
    showVoiceEntry: false,
    voiceLoading: false,
    asrText: '',
    evidenceList: [],
    showLocation: false,
    locationText: '',
    countdownText: '',
    deadlineText: '',
    countdownExpired: false,
    canCancel: false,
    canReschedule: false,
    canConfirm: false,
    canDispute: false,
    subscribeTip: '',
  },

  onLoad(options) {
    if (!ensureRole([ROLE.CHILD, ROLE.ELDER])) return;
    const role = getRole();
    const isElder = role === ROLE.ELDER;
    this.setData({
      id: options.id || '',
      role,
      isElder,
    });
    if (isElder) {
      wx.setNavigationBarTitle({ title: '订单详情（只读）' });
    }
  },

  onShow() {
    if (!ensureRole([ROLE.CHILD, ROLE.ELDER])) return;
    this.loadOrder();
  },

  onHide() {
    this.clearTimer();
  },

  onUnload() {
    this.clearTimer();
    if (this._audio) {
      this._audio.destroy();
      this._audio = null;
    }
  },

  clearTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  },

  async loadOrder() {
    if (!this.data.id) {
      this.setData({ loading: false });
      return;
    }
    this.setData({ loading: true });
    try {
      const order = await getOrder(this.data.id);
      if (!order) {
        this.setData({ loading: false });
        return;
      }
      this.applyOrder(order);
      this.loadEvidence(order);
      this.requestSubscribeOnce();
    } catch (err) {
      wx.showToast({ title: '订单加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  applyOrder(order) {
    const role = this.data.role;
    const isElder = role === ROLE.ELDER;
    const status = order.status;
    const scheduled = order.scheduleType === 'SCHEDULED' && !!order.scheduledStartTime;

    const tone = statusTone(status);
    const statusClass = tone === 'danger' ? 'tag--danger' : tone === 'ok' ? 'tag--ok' : tone === 'warn' ? 'tag--warn' : '';

    const view = {
      id: order.id,
      category: order.category,
      serviceTask: order.serviceTask || '',
      status,
      statusText: statusLabel(status),
      statusTone: tone,
      statusClass,
      priceText: formatPrice(order.priceFinal),
      refPriceText: formatPrice(order.priceRef),
      feeText: formatPrice(order.appointmentFee || 0),
      createdText: order.createdAt ? formatTime(order.createdAt) : '',
      scheduleText: scheduled
        ? formatTime(order.scheduledStartTime) + ' ~ ' + formatClock(order.scheduledEndTime)
        : '立即上门',
      reminderText: scheduled ? (order.reminderSent ? '已发送（24h / 2h）' : '待发送') : '',
      scheduleStatusText: scheduled ? order.scheduleStatus : '',
      addressText: order.address || order.region || order.regionAddress || '',
      providerText: order.providerDisplayName || order.displayName || '',
      paidByText: paidByLabel(order.paidBy),
      completionText: completionTypeLabel(order.completionType),
      elderAuthorizedVoice: !!order.elderAuthorizedVoice,
      appointmentFee: Number(order.appointmentFee || 0),
    };

    const canCancel =
      !isElder &&
      ['PENDING_PAY', 'PENDING_ACCEPT', 'ACCEPTED'].indexOf(status) !== -1;
    const canReschedule =
      !isElder &&
      scheduled &&
      ['SCHEDULED', 'PENDING_ACCEPT'].indexOf(order.scheduleStatus) !== -1 &&
      Number(order.scheduledStartTime) > Date.now();
    const canConfirm = !isElder && status === 'PENDING_CONFIRM';
    const showLocation = ['DEPARTED', 'ARRIVED', 'IN_SERVICE'].indexOf(status) !== -1;

    this.setData({
      view,
      timelineEvents: order.events || order.statusHistory || [],
      // @rule M-12/M-03/G-18 未授权语音时整块不渲染，连接口都不出现
      showVoiceEntry: !isElder && !!order.elderAuthorizedVoice,
      showLocation,
      locationText: showLocation
        ? (order.providerLocationText || LOCATION_STAGE[status] || '服务人员位置更新中')
        : '',
      canCancel,
      canReschedule,
      canConfirm,
      canDispute: canConfirm,
      asrText: '',
    });

    this.setupCountdown(order, scheduled);
  },

  setupCountdown(order, scheduled) {
    this.clearTimer();
    if (!scheduled) return;
    const deadline = cancelDeadline(order.scheduledStartTime);
    const tick = () => {
      const remaining = deadline - Date.now();
      this.setData({
        countdownText: formatCountdown(remaining),
        deadlineText: formatTime(deadline),
        countdownExpired: remaining <= 0,
      });
    };
    tick();
    this._timer = setInterval(tick, 1000);
  },

  /**
   * 履约证据：后端已在订单详情里把 object key 换成短期签名 URL
   * （completionEvidenceUrls），前端直接消费，不再单独请求证据接口。
   */
  loadEvidence(order) {
    const keys = order.completionEvidence || [];
    const urls = order.completionEvidenceUrls || [];
    if (!keys.length && !urls.length) {
      this.setData({ evidenceList: [] });
      return;
    }

    const urlMap = {};
    urls.forEach((item) => {
      if (item && item.objectKey) {
        urlMap[item.objectKey] = item.url || '';
      }
    });

    // 分类型留证：按完成类型顺序兜底展示（G-28/M-15）。
    const fallbackLabels =
      order.completionType === 'MEDICAL'
        ? ['医嘱摘要', '报告照片', '身体状况']
        : ['物品照片', '完成照片'];
    const sourceKeys = keys.length ? keys : urls.map((item) => item.objectKey);

    const evidenceList = sourceKeys.map((key, index) => ({
      key,
      label: fallbackLabels[index] || '留证 ' + (index + 1),
      url: urlMap[key] || '',
      failed: false,
    }));
    this.setData({ evidenceList });
  },

  requestSubscribeOnce() {
    if (this._askedSubscribe || this.data.isElder) return;
    this._askedSubscribe = true;
    requestOrderUpdates().then((result) => {
      if (result.ok) {
        this.setData({ subscribeTip: '' });
        return;
      }
      // @rule M-11 订阅失败时页面内保留状态刷新入口，并给出站内提示
      this.setData({ subscribeTip: '订阅消息未开启，可留在本页查看最新状态' });
      if (result.reason === 'fail' || result.reason === 'rejected') {
        wx.showToast({ title: '订阅提醒未开启，可在本页查看状态', icon: 'none' });
      }
    });
  },

  async onPlayVoice() {
    // 为什么拦截：老人关闭语音授权时连请求都不发起（M-12/G-18）。
    if (!this.data.showVoiceEntry || this.data.voiceLoading) return;
    this.setData({ voiceLoading: true });
    try {
      const res = await getVoice(this.data.id);
      this.setData({
        asrText: (res && res.asrText) || '（无文字摘要）',
        voiceLoading: false,
      });
      if (res && res.audioUrl) {
        if (this._audio) this._audio.destroy();
        // 短期签名地址仅存于音频实例，不写本地缓存（M-10）。
        this._audio = wx.createInnerAudioContext();
        this._audio.src = res.audioUrl;
        this._audio.play();
      }
    } catch (err) {
      this.setData({ voiceLoading: false });
      wx.showToast({ title: '语音暂不可用或未授权', icon: 'none' });
    }
  },

  onCancelOrder() {
    if (!this.data.canCancel) return;
    wx.showModal({
      title: '取消订单',
      editable: true,
      placeholderText: '请填写取消原因（可选）',
      content: '',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中', mask: true });
        try {
          await cancelOrder(this.data.id, res.content || '');
          wx.hideLoading();
          wx.showToast({ title: '已取消', icon: 'none' });
          this.loadOrder();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '取消失败', icon: 'none' });
        }
      },
    });
  },

  onReschedule() {
    if (!this.data.canReschedule) return;
    // 后端暂未提供改约接口，前端不再进入不存在的 /orders/:id/reschedule 流程。
    wx.showToast({ title: '改约功能暂未开放', icon: 'none' });
  },

  onConfirmOrder() {
    if (!this.data.canConfirm) return;
    wx.showModal({
      title: '确认完成',
      content: '确认服务已完成？确认后将进入结算。',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '提交中', mask: true });
        try {
          await confirmOrder(this.data.id);
          wx.hideLoading();
          wx.showToast({ title: '已确认', icon: 'success' });
          this.loadOrder();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '确认失败', icon: 'none' });
        }
      },
    });
  },

  onDispute() {
    if (!this.data.canDispute) return;
    wx.showModal({
      title: '提出异议',
      editable: true,
      placeholderText: '请描述问题，便于平台核实处理',
      success: async (res) => {
        if (!res.confirm) return;
        const reason = String(res.content || '').trim();
        if (!reason) {
          // 为什么拦截：异议必须说明理由，服务端需据此冻结结算并进入裁决（B-22/G-29）。
          wx.showToast({ title: '请填写异议原因', icon: 'none' });
          return;
        }
        wx.showLoading({ title: '提交中', mask: true });
        try {
          await disputeOrder(this.data.id, reason);
          wx.hideLoading();
          wx.showToast({ title: '已提交异议', icon: 'none' });
          this.loadOrder();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || '提交失败', icon: 'none' });
        }
      },
    });
  },

  onGoPay() {
    wx.redirectTo({ url: '/pages/pay/index?orderId=' + encodeURIComponent(this.data.id) });
  },

  onOpenMap(e) {
    const dataset = e.currentTarget.dataset || {};
    const address = dataset.address || '';
    if (!address) return;
    if (dataset.latitude && dataset.longitude) {
      wx.openLocation({
        latitude: Number(dataset.latitude),
        longitude: Number(dataset.longitude),
        name: '服务地点',
        address,
        scale: 16,
      });
      return;
    }
    wx.setClipboardData({
      data: address,
      success: () => wx.showToast({ title: '地址已复制，请在地图App中粘贴', icon: 'none' }),
    });
  },

  onPreviewEvidence(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    // 只预览已成功加载的图片，避免失败项把预览打断
    const urls = this.data.evidenceList
      .filter((item) => item.url && !item.failed)
      .map((item) => item.url);
    wx.previewImage({ current: url, urls: urls.length ? urls : [url] });
  },

  /** 图片加载失败兜底：改渲染占位块，避免控制台反复报错。 */
  onImageError(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = this.data.evidenceList.slice();
    if (!list[index] || list[index].failed) return;
    list[index] = Object.assign({}, list[index], { failed: true });
    this.setData({ evidenceList: list });
  },
});
