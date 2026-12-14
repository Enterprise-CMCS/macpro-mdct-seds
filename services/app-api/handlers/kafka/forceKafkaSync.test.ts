import { beforeEach, describe, expect, it, vi } from "vitest";
import { main as forceKafkaSync } from "./forceKafkaSync.ts";
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";

const mockDynamo = mockClient(DynamoDBDocumentClient);

const mockBatchWrite = vi.fn().mockResolvedValue({ UnprocessedItems: {} });
mockDynamo.on(BatchWriteCommand).callsFake(mockBatchWrite);

const mockScan = vi.fn().mockResolvedValue({ Count: 0 });
mockDynamo.on(ScanCommand).callsFake(mockScan);

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/;

describe("forceKafkaSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should read literally everything from every table, then write it back with slight modifications", async () => {
    // We will mock only the first scan
    mockScan.mockResolvedValueOnce({ Count: 1, Items: [{ foo: "bar" }] });

    await forceKafkaSync();

    expect(mockScan).toHaveBeenCalledTimes(5);
    expect(mockBatchWrite).toHaveBeenCalled();

    // I don't want to test the exact table name,
    // but it's a key in the params object.
    // So digging into the params object gets a bit awkward here.
    // What I do want to verify is that the lastSynced property was added.
    const firstBatchWriteParams = mockBatchWrite.mock.calls[0][0];
    const requestItems = Object.values(firstBatchWriteParams.RequestItems);
    const request = (requestItems as any)[0][0];
    expect(request.PutRequest.Item).toEqual({
      foo: "bar",
      lastSynced: expect.stringMatching(ISO_DATE_REGEX),
    });
  });

  it("should combine items from different pages into full batches", async () => {
    const pageOfTestItems = Array.from({ length: 20 }, () => ({ foo: "bar" }));
    mockScan
      .mockResolvedValueOnce({
        Items: pageOfTestItems,
        LastEvaluatedKey: "page-1",
      })
      .mockResolvedValueOnce({ Items: pageOfTestItems });

    await forceKafkaSync();

    // 40 items arrive in the 2 pages we get, but should be written as 25 + 15 since it bumps against the MAX_BATCH_SIZE.
    expect(mockBatchWrite).toHaveBeenCalledTimes(2);
    const [firstBatch, secondBatch] = mockBatchWrite.mock.calls.map(
      ([params]) => Object.values(params.RequestItems)[0]
    );
    expect(firstBatch).toHaveLength(25);
    expect(secondBatch).toHaveLength(15);
  });
});
