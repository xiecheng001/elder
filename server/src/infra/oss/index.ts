import { createHmac } from 'node:crypto';
import { badRequest } from '../../domain/errors';

/**
 * 对象存储适配器 + Mock 实现。
 * @rule B-06 音频/证据只存对象 key，禁止二进制或 base64 入库
 * @rule G-08 audioRef 只签发短期签名 URL
 */

/** 证据上传协议：FORM 为 OSS POST 表单直传，PUT 为预签名 URL 直传。 */
export type EvidenceUploadType = 'FORM' | 'PUT';

export interface PresignedGetResult {
  url: string;
  objectKey: string;
  expiresAt: number;
}

export interface PresignedPutResult {
  uploadType: 'PUT';
  url: string;
  method: 'PUT';
  headers: { 'Content-Type': string };
  objectKey: string;
  expiresAt: number;
}

export interface PresignedPostFields {
  key: string;
  policy: string;
  signature: string;
  OSSAccessKeyId: string;
  success_action_status: string;
  'Content-Type': string;
}

export interface PresignedPostResult {
  uploadType: 'FORM';
  method: 'POST';
  action: string;
  fields: PresignedPostFields;
  objectKey: string;
  expiresAt: number;
}

export interface OssObjectMeta {
  exists: boolean;
  size: number;
  contentType: string | null;
}

export interface OssAdapter {
  signedGetUrl(objectKey: string, ttlSeconds: number): Promise<PresignedGetResult>;
  presignPut(objectKey: string, contentType: string, expiresInSeconds: number): Promise<PresignedPutResult>;
  presignPost(
    objectKey: string,
    contentType: string,
    expiresInSeconds: number,
    maxBytes: number,
  ): Promise<PresignedPostResult>;
  headObject(objectKey: string): Promise<OssObjectMeta>;
}

export const EVIDENCE_URL_TTL_SECONDS = 10 * 60;
export const AUDIO_URL_TTL_SECONDS = 15 * 60;
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;

export function evidenceKeyPrefix(orderId: string): string {
  return `evidence/${orderId}/`;
}

/** evidence 对象 key 必须限定在 evidence/<orderId>/ 前缀内。 */
export function assertEvidenceObjectKey(orderId: string, objectKey: string): void {
  const prefix = evidenceKeyPrefix(orderId);
  // 为什么校验前缀：证据 key 由客户端回传，若不锁定 evidence/<orderId>/，
  // 服务方或运营可能引用/覆盖其他订单的证据（Rule G-28/B-20）。
  if (!objectKey.startsWith(prefix) || objectKey.includes('..') || objectKey.length > 256) {
    throw badRequest('EVIDENCE_KEY_INVALID', `证据 key 必须位于 ${prefix} 下`);
  }
}

export function assertImageContentType(contentType: string): void {
  // Rule B-20: 仅允许图片类证据，拒绝任意二进制上传
  if (!/^image\//i.test(contentType)) {
    throw badRequest('EVIDENCE_CONTENT_TYPE_INVALID', '证据仅支持 image/* 类型');
  }
}

interface MockObject {
  size: number;
  contentType: string | null;
  /** 本地联调时保存上传内容，便于前端直接展示 */
  data?: Buffer;
}

/**
 * Mock OSS：内存保存对象元数据并签发假 URL。
 * TODO: 接入真实 OSS（阿里云 OSS / S3），替换 signedGetUrl/presignPut/presignPost/headObject。
 */
export class MockOssAdapter implements OssAdapter {
  private readonly objects = new Map<string, MockObject>();

  constructor(
    private readonly endpoint = 'https://mock-oss.local',
    private readonly bucket = 'mock-bucket',
    private readonly accessKeyId = 'MOCK_ACCESS_KEY_ID',
    private readonly accessKeySecret = 'MOCK_ACCESS_KEY_SECRET',
  ) {}

  async signedGetUrl(objectKey: string, ttlSeconds: number): Promise<PresignedGetResult> {
    // TODO: 接入真实 OSS，改为对 objectKey 生成带 Expires/Signature 的 GET 签名
    const expiresAt = Date.now() + ttlSeconds * 1000;
    // 本地联调使用相对地址，经 Vite 代理到后端 Mock OSS 读取接口
    return {
      url: `${this.endpoint}/object?key=${encodeURIComponent(objectKey)}&X-Mock-Signature=get&Expires=${expiresAt}`,
      objectKey,
      expiresAt,
    };
  }

  async presignPut(
    objectKey: string,
    contentType: string,
    expiresInSeconds: number,
  ): Promise<PresignedPutResult> {
    // TODO: 接入真实 OSS，改为 V4 预签名 PUT URL（含 Content-Type 约束）
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    return {
      uploadType: 'PUT',
      // 本地 Mock：相对地址 + 后端 /api/mock/oss/upload 接收原始文件
      url: `${this.endpoint}/upload?key=${encodeURIComponent(objectKey)}&X-Mock-Signature=put&Expires=${expiresAt}`,
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      objectKey,
      expiresAt,
    };
  }

  async presignPost(
    objectKey: string,
    contentType: string,
    expiresInSeconds: number,
    maxBytes: number,
  ): Promise<PresignedPostResult> {
    // TODO: 接入真实 OSS，action/accessKeyId 改由 OSS_BUCKET/OSS_ACCESS_KEY_ID 注入
    const expiresAt = Date.now() + expiresInSeconds * 1000;
    // policy 只能约束前缀，不能约束完整 key：objectKey 由服务端生成，客户端只能原样回填。
    const keyPrefix = objectKey.slice(0, objectKey.lastIndexOf('/') + 1);
    const policy = {
      expiration: new Date(expiresAt).toISOString(),
      conditions: [
        ['starts-with', '$key', keyPrefix],
        // 为什么限制大小：直传绕过后端，必须在 policy 内阻止超大文件写入证据桶
        ['content-length-range', 0, maxBytes],
        ['eq', '$Content-Type', contentType],
      ],
    };
    const policyBase64 = Buffer.from(JSON.stringify(policy)).toString('base64');
    // OSS V1 表单签名：HMAC-SHA1(policyBase64, accessKeySecret) -> base64
    const signature = createHmac('sha1', this.accessKeySecret)
      .update(policyBase64)
      .digest('base64');
    return {
      uploadType: 'FORM',
      method: 'POST',
      action: this.actionUrl(),
      fields: {
        key: objectKey,
        policy: policyBase64,
        signature,
        OSSAccessKeyId: this.accessKeyId,
        success_action_status: '200',
        'Content-Type': contentType,
      },
      objectKey,
      expiresAt,
    };
  }

  async headObject(objectKey: string): Promise<OssObjectMeta> {
    // TODO: 接入真实 OSS，改为调用 HeadObject 获取 Content-Length/Content-Type
    const object = this.objects.get(objectKey);
    if (!object) {
      return { exists: false, size: 0, contentType: null };
    }
    return { exists: true, size: object.size, contentType: object.contentType };
  }

  /** 测试/本地联调辅助：模拟客户端 PUT 成功后对象存在。 */
  registerMockObject(
    objectKey: string,
    size: number,
    contentType: string | null,
    data?: Buffer,
  ): void {
    this.objects.set(objectKey, { size, contentType, data });
  }

  /** 本地联调辅助：读取已上传对象内容。 */
  getObject(objectKey: string): MockObject | null {
    return this.objects.get(objectKey) ?? null;
  }

  /** OSS 表单直传地址：https://<bucket>.<endpoint host>。 */
  private actionUrl(): string {
    if (this.endpoint.startsWith('/')) {
      return `${this.endpoint}/form`;
    }
    const raw = /^https?:\/\//i.test(this.endpoint) ? this.endpoint : `https://${this.endpoint}`;
    const url = new URL(raw);
    return `${url.protocol}//${this.bucket}.${url.host}`;
  }
}
