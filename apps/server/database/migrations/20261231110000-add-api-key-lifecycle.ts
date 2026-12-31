import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddApiKeyLifecycle20261231110000 implements MigrationInterface {
  name = 'AddApiKeyLifecycle20261231110000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "api_keys"
        ADD COLUMN "key_hint" varchar(8),
        ADD COLUMN "replaces_key_id" bigint,
        ADD COLUMN "last_allowed_at" timestamptz,
        ADD COLUMN "allowed_count" int NOT NULL DEFAULT 0,
        ADD COLUMN "window_started_at" timestamptz,
        ADD COLUMN "window_count" int NOT NULL DEFAULT 0,
        ADD CONSTRAINT "FK_api_keys_replaces" FOREIGN KEY ("replaces_key_id")
          REFERENCES "api_keys" ("id") ON DELETE SET NULL
    `);
    await queryRunner.query(
      'CREATE INDEX "IDX_api_keys_replaces_key_id" ON "api_keys" ("replaces_key_id")',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX "IDX_api_keys_replaces_key_id"');
    await queryRunner.query(`
      ALTER TABLE "api_keys"
        DROP CONSTRAINT "FK_api_keys_replaces",
        DROP COLUMN "window_count",
        DROP COLUMN "window_started_at",
        DROP COLUMN "allowed_count",
        DROP COLUMN "last_allowed_at",
        DROP COLUMN "replaces_key_id",
        DROP COLUMN "key_hint"
    `);
  }
}
