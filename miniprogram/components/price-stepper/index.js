/**
 * 出价控件：相对参考价 ±5% 快速调整 + 手动输入。
 * 超出范围时本组件不拦截，只标红并抛事件；由页面要求填写理由并提示「将进入审核」（G-21）。
 *
 * @rule G-21 子女端出价 ±5%，超出需理由进审核
 * @rule B-19 老人端不可浮动（仅子女端使用本组件）
 */
Component({
  properties: {
    refPrice: { type: Number, value: 0 },
    value: { type: Number, value: 0 },
    disabled: { type: Boolean, value: false },
  },

  data: {
    min: '0.00',
    max: '0.00',
    outOfRange: false,
    diffText: '',
  },

  observers: {
    'refPrice, value': function (refPrice, value) {
      this.refresh(refPrice, value);
    },
  },

  methods: {
    refresh(refPrice, value) {
      const ref = Number(refPrice) || 0;
      const min = Math.round(ref * 0.95 * 100) / 100;
      const max = Math.round(ref * 1.05 * 100) / 100;
      const current = Number(value) || 0;
      const outOfRange = current < min || current > max;
      let diffText = '';
      if (ref > 0 && current > 0) {
        const diff = ((current - ref) / ref) * 100;
        diffText = '相对参考价 ' + (diff > 0 ? '+' : '') + diff.toFixed(1) + '%';
      }
      this.setData({
        min: min.toFixed(2),
        max: max.toFixed(2),
        outOfRange,
        diffText,
      });
    },

    step(percent) {
      if (this.data.disabled) return;
      const ref = Number(this.data.refPrice) || 0;
      if (ref <= 0) {
        wx.showToast({ title: '请先获取参考价', icon: 'none' });
        return;
      }
      // 步进 1%，允许越过 5% 边界，由页面提示需理由。
      const stepValue = Math.max(1, Math.round(ref * percent * 100) / 100);
      const next = Math.max(0, Math.round((Number(this.data.value) + stepValue) * 100) / 100);
      this.emit(next);
    },

    onDecrease() {
      this.step(-0.01);
    },

    onIncrease() {
      this.step(0.01);
    },

    onInput(e) {
      if (this.data.disabled) return;
      const raw = e.detail.value;
      if (raw === '') {
        this.emit(0);
        return;
      }
      const next = Number(raw);
      if (!Number.isFinite(next)) return;
      this.emit(Math.max(0, Math.round(next * 100) / 100));
    },

    emit(value) {
      this.triggerEvent('change', { value });
    },
  },
});
