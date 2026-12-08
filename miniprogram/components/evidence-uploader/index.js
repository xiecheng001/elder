/**
 * 履约证据上传（接单人端）。
 * 流程：wx.chooseMedia → 服务端 presign → wx.uploadFile 直传 → confirm 写入 completion_evidence。
 * 组件只展示本地临时图与上传状态，不缓存任何远端地址（M-10）。
 *
 * @rule B-20 预签名直传
 * @rule G-28 陪诊类：医嘱摘要/报告照片/身体状况；跑腿类：物品照片/完成照片
 * @rule M-16 证据上传不影响字段白名单（不渲染语音/ASR/子女备注）
 */
import { uploadEvidence } from '../../services/pay.js';

const MEDICAL_ITEMS = [
  { type: 'MEDICAL_ORDER', label: '医嘱摘要' },
  { type: 'REPORT_PHOTO', label: '报告照片' },
  { type: 'BODY_CONDITION', label: '身体状况' },
];

const ERRAND_ITEMS = [
  { type: 'ITEM_PHOTO', label: '物品照片' },
  { type: 'FINISH_PHOTO', label: '完成照片' },
];

Component({
  properties: {
    orderId: { type: String, value: '' },
    completionType: { type: String, value: 'ERRAND' },
    disabled: { type: Boolean, value: false },
  },

  data: {
    items: [],
    uploadingType: '',
  },

  observers: {
    completionType: function (type) {
      this.buildItems(type);
    },
  },

  lifetimes: {
    attached() {
      // 保证首次渲染即有证据槽位（观察器在部分基础库下不触发初始化）。
      if (!this.data.items.length) this.buildItems(this.data.completionType);
    },
  },

  methods: {
    buildItems(type) {
      const source = type === 'MEDICAL' ? MEDICAL_ITEMS : ERRAND_ITEMS;
      this.setData({
        items: source.map((item) =>
          Object.assign({}, item, { localPath: '', objectKey: '', status: 'idle' })
        ),
      });
    },

    choose(e) {
      const type = e.currentTarget.dataset.type;
      if (this.data.disabled || this.data.uploadingType) return;
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['camera', 'album'],
        success: (res) => {
          const file = res.tempFiles && res.tempFiles[0];
          if (!file) return;
          this.upload(type, file.tempFilePath);
        },
        fail: () => {
          // 用户取消选图，不提示。
        },
      });
    },

    async upload(type, filePath) {
      this.setData({ uploadingType: type });
      wx.showLoading({ title: '上传中', mask: true });
      try {
        const res = await uploadEvidence(this.data.orderId, {
          filePath,
          evidenceType: type,
        });
        const items = this.data.items.map((item) => {
          if (item.type !== type) return item;
          // 仅保存本地临时路径用于预览，不写本地缓存（M-10）。
          return Object.assign({}, item, {
            localPath: filePath,
            objectKey: (res && res.objectKey) || '',
            status: 'done',
          });
        });
        this.setData({ items });
        wx.showToast({ title: '已上传', icon: 'success' });
        this.triggerEvent('change', {
          evidenceType: type,
          objectKey: res && res.objectKey,
        });
      } catch (err) {
        wx.showToast({ title: (err && err.message) || '上传失败', icon: 'none' });
      } finally {
        wx.hideLoading();
        this.setData({ uploadingType: '' });
      }
    },

    preview(e) {
      const path = e.currentTarget.dataset.path;
      if (path) wx.previewImage({ urls: [path] });
    },
  },
});
