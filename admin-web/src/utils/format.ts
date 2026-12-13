/** 订单状态统一中文文案，避免各页面各自维护。 */
export const ORDER_STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付',
  PENDING_ACCEPT: '待接单',
  ACCEPTED: '已接单',
  DEPARTED: '已出发',
  ARRIVED: '已到达',
  IN_SERVICE: '服务中',
  PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  DISPUTED: '争议中',
  EXCEPTION: '异常',
};

export function orderStatusText(status: string): string {
  return ORDER_STATUS_TEXT[status] ?? status;
}
