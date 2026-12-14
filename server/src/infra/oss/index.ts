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
 * endpoint 支持两种形态：
 * - 绝对地址（真实 OSS / 自定义反代）：直接拼接；
 * - 站内相对路径（如 `/api/mock/oss`）：用 publicBaseUrl 补成绝对地址，
 *   否则小程序 `<image>` 会把相对路径解析到自己的页面域名上导致加载失败。
 * TODO: 接入真实 OSS（阿里云 OSS / S3），替换 signedGetUrl/presignPut/presignPost/headObject。
 */
export class MockOssAdapter implements OssAdapter {
  private readonly objects = new Map<string, MockObject>();

  constructor(
    private readonly endpoint = 'https://mock-oss.local',
    private readonly bucket = 'mock-bucket',
    private readonly accessKeyId = 'MOCK_ACCESS_KEY_ID',
    private readonly accessKeySecret = 'MOCK_ACCESS_KEY_SECRET',
    /** 对外可访问的服务基址，例如 http://192.168.1.10:3000；仅相对 endpoint 时使用 */
    private readonly publicBaseUrl = '',
  ) {}

  /** 相对 endpoint 需要与 publicBaseUrl 拼接；绝对 endpoint 原样返回。 */
  private resolveBase(): string {
    if (/^https?:\/\//i.test(this.endpoint)) {
      return this.endpoint.replace(/\/+$/, '');
    }
    const base = this.publicBaseUrl.replace(/\/+$/, '');
    return `${base}${this.endpoint.startsWith('/') ? '' : '/'}${this.endpoint}`;
  }

  async signedGetUrl(objectKey: string, ttlSeconds: number): Promise<PresignedGetResult> {
    // TODO: 接入真实 OSS，改为对 objectKey 生成带 Expires/Signature 的 GET 签名
    const expiresAt = Date.now() + ttlSeconds * 1000;
    return {
      url: `${this.resolveBase()}/object?key=${encodeURIComponent(objectKey)}&X-Mock-Signature=get&Expires=${expiresAt}`,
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
      url: `${this.resolveBase()}/upload?key=${encodeURIComponent(objectKey)}&X-Mock-Signature=put&Expires=${expiresAt}`,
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

  /** OSS 表单直传地址：https://<bucket>.<endpoint host>；Mock 相对端点走 /form。 */
  private actionUrl(): string {
    if (!/^https?:\/\//i.test(this.endpoint)) {
      return `${this.resolveBase()}/form`;
    }
    const url = new URL(this.endpoint);
    return `${url.protocol}//${this.bucket}.${url.host}`;
  }
}
