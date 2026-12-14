import dynamoDb, { MAX_BATCH_SIZE } from "../../libs/dynamodb-lib.ts";

const tableNames = [
  process.env.FormAnswersTable,
  process.env.FormQuestionsTable,
  process.env.FormTemplatesTable,
  process.env.StateFormsTable,
  process.env.AuthUserTable,
] as string[];

const mergeLastSynced = (items: any[], syncDateTime: string) =>
  items.map((item: any) => ({ ...item, lastSynced: syncDateTime }));

const writeBatch = async (
  tableName: string,
  items: any[],
  syncDateTime: string
) => {
  const updatedItems = mergeLastSynced(items, syncDateTime);
  await dynamoDb.putMultiple(tableName, updatedItems, JSON.stringify);
};

/**
 * Reads the table one page at a time, and writes every item back
 * (with a new lastSynced time stamp) as soon as a full batch is ready.
 */
const syncTable = async (tableName: string, syncDateTime: string) => {
  // Batches may combine items from multi pages.
  let batch: any[] = [];

  const pages = dynamoDb.scanPages({ TableName: tableName });
  for await (const items of pages) {
    for (const item of items) {
      batch.push(item);
      if (batch.length === MAX_BATCH_SIZE) {
        await writeBatch(tableName, batch, syncDateTime);
        batch = [];
      }
    }
  }

  // The last batch of the table is usually smaller than MAX_BATCH_SIZE
  if (batch.length > 0) {
    await writeBatch(tableName, batch, syncDateTime);
  }
};

/**
 * Only called manually, via the AWS web UI. We will not have a user token,
 * so we cannot (and don't need to) use the standard `handler()` wrapper.
 */
export const main = async () => {
  const syncDateTime = new Date().toISOString();

  for (const tableName of tableNames) {
    console.log(`Starting to scan table ${tableName}`);

    try {
      await syncTable(tableName, syncDateTime);
    } catch (error) {
      console.error(`Sync failed for the table ${tableName}
                    Error: ${error}`);
      throw error;
    }
  }

  return "Success!";
};
