import { DynamoDBClient, ConditionalCheckFailedException } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, QueryCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { SNSClient, PublishCommand, GetSMSSandboxAccountStatusCommand, ListSMSSandboxPhoneNumbersCommand, CreateSMSSandboxPhoneNumberCommand, DeleteSMSSandboxPhoneNumberCommand, VerifySMSSandboxPhoneNumberCommand } from "@aws-sdk/client-sns";
import type { Notifier } from "./notify.js";
import { postToSlack } from "./notify.js";
import type { Item, KV, Photos } from "./store.js";
import type { JudgeFn } from "./judge.js";
import { JUDGE_PROMPT, judgeUserText, parseReply } from "./judge.js";

export class DynamoKV implements KV {
  private doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  constructor(private readonly table: string) {}
  async list(pk: string): Promise<Item[]> {
    const out: Item[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.doc.send(new QueryCommand({ TableName: this.table, KeyConditionExpression: "pk = :p", ExpressionAttributeValues: { ":p": pk }, ExclusiveStartKey: start, ConsistentRead: true }));
      for (const i of r.Items ?? []) out.push({ sk: String(i["sk"]), data: (i["data"] ?? {}) as Record<string, unknown> });
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }
  async put(pk: string, sk: string, data: object) {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { pk, sk, data } }));
  }
  async create(pk: string, sk: string, data: object) {
    try {
      await this.doc.send(new PutCommand({ TableName: this.table, Item: { pk, sk, data }, ConditionExpression: "attribute_not_exists(pk)" }));
      return true;
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException) return false;
      throw e;
    }
  }
  async del(pk: string, sk: string) {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk, sk } }));
  }
}

export class S3Photos implements Photos {
  private s3 = new S3Client({});
  constructor(private readonly bucket: string) {}
  async put(key: string, bytes: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: contentType }));
  }
  async get(key: string) {
    return { url: await getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: 3600 }) };
  }
}

/** The vision judge on Amazon Bedrock. The model id must be one your account has access to. */
export function bedrockJudge(modelId: string): JudgeFn {
  const client = new BedrockRuntimeClient({});
  return async ({ quest, caption, jpeg }) => {
    const r = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: JUDGE_PROMPT }],
        messages: [{ role: "user", content: [{ image: { format: "jpeg", source: { bytes: jpeg } } }, { text: judgeUserText(quest, caption) }] }],
        inferenceConfig: { maxTokens: 300, temperature: 0.2 },
      }),
    );
    const text = (r.output?.message?.content ?? []).map((c) => ("text" in c ? c.text : "")).join("");
    return { ...parseReply(text), judge: "bedrock" };
  };
}

/** Slack through its webhook, SMS through Amazon SNS. New AWS accounts can only text numbers verified in the SNS sandbox. */
export function awsNotifier(): Notifier {
  const sns = new SNSClient({});
  let cached: { at: number; value: boolean } | null = null;
  return {
    slack: postToSlack,
    async sms(phone, text) {
      await sns.send(new PublishCommand({ PhoneNumber: phone, Message: text, MessageAttributes: { "AWS.SNS.SMS.SMSType": { DataType: "String", StringValue: "Transactional" } } }));
    },
    sandbox: {
      async inSandbox() {
        if (cached && Date.now() - cached.at < 10 * 60_000) return cached.value;
        const r = await sns.send(new GetSMSSandboxAccountStatusCommand({}));
        cached = { at: Date.now(), value: r.IsInSandbox !== false };
        return cached.value;
      },
      async verified() {
        const out = new Set<string>();
        let next: string | undefined;
        do {
          const r = await sns.send(new ListSMSSandboxPhoneNumbersCommand({ NextToken: next }));
          for (const n of r.PhoneNumbers ?? []) if (n.Status === "Verified" && n.PhoneNumber) out.add(n.PhoneNumber);
          next = r.NextToken;
        } while (next);
        return out;
      },
      async sendCode(phone) {
        try {
          await sns.send(new CreateSMSSandboxPhoneNumberCommand({ PhoneNumber: phone, LanguageCode: "en-US" }));
        } catch (e) {
          // A number already pending: start over so a fresh code goes out.
          if (!/exist/i.test(String((e as Error).message))) throw e;
          await sns.send(new DeleteSMSSandboxPhoneNumberCommand({ PhoneNumber: phone }));
          await sns.send(new CreateSMSSandboxPhoneNumberCommand({ PhoneNumber: phone, LanguageCode: "en-US" }));
        }
      },
      async verify(phone, code) {
        await sns.send(new VerifySMSSandboxPhoneNumberCommand({ PhoneNumber: phone, OneTimePassword: code.trim() }));
      },
    },
  };
}
