/**
 * 订单状态时间线。
 * 主链路 PENDING_ACCEPT → ACCEPTED → DEPARTED → ARRIVED → IN_SERVICE → PENDING_CONFIRM → COMPLETED，
 * 取消/异常/争议单独标识，不绘制为正常节点。
 *
 * @rule M-17 状态时间线
 * @rule B-09 状态由服务端状态机推进，前端只展示
 */
import {
  buildTimeline,
  isAbnormalStatus,
  STATUS_LABEL,
} from '../../utils/format.js';

Component({
  properties: {
    status: { type: String, value: '' },
    events: { type: Array, value: [] },
  },

  data: {
    nodes: [],
    abnormal: false,
    abnormalText: '',
    pendingPay: false,
    pendingPayText: '',
  },

  observers: {
    'status, events': function (status, events) {
      const nodes = buildTimeline(status, events);
      const abnormal = isAbnormalStatus(status);
      this.setData({
        nodes,
        abnormal,
        abnormalText: abnormal ? STATUS_LABEL[status] || status : '',
        pendingPay: status === 'PENDING_PAY',
        pendingPayText: status === 'PENDING_PAY' ? '支付成功后进入派单流程' : '',
      });
    },
  },
});
