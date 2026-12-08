import { PgBoss, type Db as PgBossDb, type SendOptions } from "pg-boss";
import {
  IntentsQuoteTTLSeconds,
  OneHour,
  OneMinute,
  Queue,
} from "../constants";
import { startWorkers } from "./workers";
import { pgSSLOptions } from "../pgSSL";
import { env } from "../env";

export class Scheduler {
  private static instance: Promise<Scheduler> | null = null;
  private stopWorkers?: () => Promise<void>;

  constructor(public readonly boss: PgBoss) {}

  static getInstance = async () => {
    Scheduler.instance ??= Scheduler.connect().catch((e) => {
      Scheduler.instance = null;
      throw e;
    });

    return Scheduler.instance;
  };

  static start = () => Scheduler.getInstance();

  static send = async (name: string, data: object, options?: SendOptions) => {
    const scheduler = await Scheduler.getInstance();
    return scheduler.boss.send(name, data, options);
  };

  static enqueueEvent = (
    appId: string | null,
    eventId: string,
    db?: PgBossDb,
  ) => {
    return Scheduler.send(Queue.EventFanout, { appId, eventId }, { db });
  };

  static enqueueSettle = (transferId: string, db?: PgBossDb) => {
    return Scheduler.send(
      Queue.SettleTransfer,
      { transferId },
      { singletonKey: transferId, db },
    );
  };

  static enqueueX402SettlementFollowUp = (
    data: { transferId: string } & Record<string, unknown>,
    db?: PgBossDb,
  ) => {
    return Scheduler.send(Queue.x402SettlementFollowUp, data, {
      singletonKey: data.transferId,
      startAfter: 5,
      db,
    });
  };

  static enqueueRefund = (transferId: string, db?: PgBossDb) => {
    return Scheduler.send(
      Queue.RefundTransfer,
      { transferId },
      { singletonKey: transferId, db },
    );
  };

  static enqueueRecover = (
    transferId: string,
    tokenAddress: string,
    db?: PgBossDb,
  ) => {
    return Scheduler.send(
      Queue.RecoverTransfer,
      { transferId, tokenAddress },
      { singletonKey: `${transferId}:${tokenAddress.toLowerCase()}`, db },
    );
  };

  static enqueueUntrack = (
    transferId: string,
    startAfter: number,
    db?: PgBossDb,
  ) => {
    return Scheduler.send(
      Queue.UntrackTransfer,
      { transferId },
      { singletonKey: transferId, startAfter, db },
    );
  };

  static enqueueForward = (forwardId: string, db?: PgBossDb) => {
    return Scheduler.send(
      Queue.OperatorForward,
      { forwardId },
      { singletonKey: forwardId, db },
    );
  };

  static enqueuePayoutAttest = (transferId: string, db?: PgBossDb) => {
    return Scheduler.send(
      Queue.PayoutAttest,
      { transferId },
      { singletonKey: transferId, db },
    );
  };

  static enqueuePayoutMint = (transferId: string, db?: PgBossDb) => {
    return Scheduler.send(
      Queue.PayoutMint,
      { transferId },
      { singletonKey: transferId, db },
    );
  };

  static enqueueIntentsStatus = (transferId: string) => {
    return Scheduler.send(
      Queue.IntentsStatus,
      { transferId },
      { singletonKey: transferId, startAfter: 30 },
    );
  };

  private static connect = async () => {
    const boss = new PgBoss({
      connectionString: env.KITE_PG_DB_URL,
      ...pgSSLOptions,
      useListenNotify: true,
      max: env.KITE_PG_BOSS_POOL_MAX,
      openTelemetry: {
        propagateContext: true,
      },
    });

    boss.on("error", console.error);
    boss.on("warning", console.warn);

    await boss.start();
    await boss.createQueue(Queue.EventFanout);
    await boss.createQueue(Queue.WebhookDeliveryDlq);
    await boss.createQueue(Queue.WebhookDelivery, {
      partition: true,
      notify: true,
      deleteAfterSeconds: OneHour,
      deadLetter: Queue.WebhookDeliveryDlq,
    });

    const OnchainJobQueue = {
      policy: "stately",
      retryLimit: 20,
      retryDelay: 5,
      retryBackoff: true,
      retryDelayMax: 2 * OneMinute,
      expireInSeconds: 10 * OneMinute,
    };

    await boss.createQueue(Queue.SettleTransfer, OnchainJobQueue);
    await boss.createQueue(Queue.RefundTransfer, OnchainJobQueue);
    await boss.createQueue(Queue.RecoverTransfer, OnchainJobQueue);
    await boss.createQueue(Queue.OperatorForward, OnchainJobQueue);
    await boss.createQueue(Queue.UntrackTransfer, OnchainJobQueue);
    await boss.createQueue(Queue.PayoutMint, OnchainJobQueue);
    await boss.createQueue(Queue.PayoutAttest, {
      ...OnchainJobQueue,
      retryLimit: 60,
      retryDelay: 15,
      retryDelayMax: 5 * OneMinute,
    });

    // polls a 1Click swap every 30s, for longer than a swap may take
    await boss.createQueue(Queue.IntentsStatus, {
      policy: "stately",
      retryLimit: (2 * IntentsQuoteTTLSeconds) / 30,
      retryDelay: 30,
      expireInSeconds: OneMinute,
    });

    await boss.createQueue(Queue.x402SettlementFollowUp, {
      policy: "stately",
      retryLimit: 120,
      retryDelay: 5,
      expireInSeconds: 2 * OneMinute,
      retentionSeconds: OneHour,
      deleteAfterSeconds: OneHour,
    });

    await boss.createQueue(Queue.TransferSweep, {
      policy: "stately",
      retryLimit: 0,
      expireInSeconds: 5 * OneMinute,
    });

    await boss.createQueue(Queue.ApiNonceCleanup, {
      policy: "stately",
      retryLimit: 0,
      expireInSeconds: 5 * OneMinute,
    });

    await boss.schedule(Queue.TransferSweep, "* * * * *");
    await boss.schedule(Queue.ApiNonceCleanup, "*/10 * * * *");

    const scheduler = new Scheduler(boss);

    scheduler.stopWorkers = await startWorkers(boss);

    return scheduler;
  };

  stop = async () => {
    await this.boss.stop();
    await this.stopWorkers?.();
  };
}
