/** Timelines in S3-compatible storage. */
import type { Readable } from 'node:stream';
import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import * as config from './config.ts';

const { endpoint, region, bucket, key, secret } = config.storage();
const s3 = new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId: key, secretAccessKey: secret } });

const nameOf = (id: string) => `replays/${id}.gittime.gz`;

export async function prepareBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

/** Saves a stream. When the stream fails, nothing is kept. */
export async function save(id: string, body: Readable): Promise<void> {
  const upload = new Upload({ client: s3, params: { Bucket: bucket, Key: nameOf(id), Body: body, ContentType: 'application/gzip' } });
  await upload.done();
}

export async function open(id: string): Promise<Readable | undefined> {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: nameOf(id) }));
    return Body as Readable | undefined;
  } catch (error) {
    if ((error as Error).name === 'NoSuchKey') return undefined;
    throw error;
  }
}

export async function remove(id: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: nameOf(id) }));
}
