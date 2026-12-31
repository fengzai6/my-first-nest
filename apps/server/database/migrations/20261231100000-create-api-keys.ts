import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateApiKeys20261231100000 implements MigrationInterface {
  name = 'CreateApiKeys20261231100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "api_keys" (
        "id" bigint NOT NULL,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        "deleted_at" TIMESTAMP,
        "owner_id" bigint NOT NULL,
        "name" character varying(64) NOT NULL,
        "key_hash" character varying(64) NOT NULL,
        "scopes" text[] NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "revoked_at" timestamptz,
        CONSTRAINT "PK_5c8a79801b44bd27b79228e1dad" PRIMARY KEY ("id"),
        CONSTRAINT "FK_api_keys_owner" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_api_keys_key_hash" ON "api_keys" ("key_hash")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_api_keys_owner_created" ON "api_keys" ("owner_id", "created_at", "id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "api_keys"`);
  }
}
