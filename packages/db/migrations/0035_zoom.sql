CREATE TYPE "public"."zoom_connection_status" AS ENUM('connected', 'needs_reconnect', 'disconnected');--> statement-breakpoint
CREATE TABLE "zoom_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"zoom_user_id" text,
	"account_id" text,
	"email" text,
	"licensed" boolean NOT NULL,
	"capacity" integer,
	"status" "zoom_connection_status" DEFAULT 'connected' NOT NULL,
	"connected_by" uuid NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"tokens_refreshed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zoom_connections_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "zoom_connections_erased" CHECK (("zoom_connections"."status" = 'disconnected' and "zoom_connections"."zoom_user_id" is null and "zoom_connections"."account_id" is null and "zoom_connections"."email" is null and "zoom_connections"."capacity" is null)
        or ("zoom_connections"."status" <> 'disconnected' and "zoom_connections"."zoom_user_id" is not null and "zoom_connections"."account_id" is not null and "zoom_connections"."email" is not null)),
	CONSTRAINT "zoom_connections_user_length" CHECK (char_length("zoom_connections"."zoom_user_id") between 1 and 200),
	CONSTRAINT "zoom_connections_account_length" CHECK (char_length("zoom_connections"."account_id") between 1 and 200),
	CONSTRAINT "zoom_connections_email_length" CHECK (char_length("zoom_connections"."email") between 1 and 320),
	CONSTRAINT "zoom_connections_capacity_positive" CHECK ("zoom_connections"."capacity" > 0)
);
--> statement-breakpoint
CREATE TABLE "zoom_oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"state_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"return_host" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zoom_oauth_states_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "zoom_oauth_states_hash_format" CHECK ("zoom_oauth_states"."state_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "zoom_oauth_states_host_format" CHECK ("zoom_oauth_states"."return_host" ~ '^[a-z0-9.-]+$' and char_length("zoom_oauth_states"."return_host") <= 253),
	CONSTRAINT "zoom_oauth_states_expires_after_created" CHECK ("zoom_oauth_states"."expires_at" > "zoom_oauth_states"."created_at")
);
--> statement-breakpoint
ALTER TABLE "zoom_connections" ADD CONSTRAINT "zoom_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zoom_connections" ADD CONSTRAINT "zoom_connections_connected_by_fk" FOREIGN KEY ("tenant_id","connected_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zoom_oauth_states" ADD CONSTRAINT "zoom_oauth_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zoom_oauth_states" ADD CONSTRAINT "zoom_oauth_states_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zoom_oauth_states" ADD CONSTRAINT "zoom_oauth_states_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."sessions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "zoom_connections_one_active" ON "zoom_connections" USING btree ("tenant_id") WHERE "zoom_connections"."status" <> 'disconnected';--> statement-breakpoint
CREATE UNIQUE INDEX "zoom_connections_active_user_key" ON "zoom_connections" USING btree ("zoom_user_id") WHERE "zoom_connections"."status" <> 'disconnected';--> statement-breakpoint
CREATE UNIQUE INDEX "zoom_oauth_states_hash_key" ON "zoom_oauth_states" USING btree ("state_hash");