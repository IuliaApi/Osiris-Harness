BEGIN;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS github_url TEXT
    CHECK (github_url IS NULL OR github_url <> '' AND octet_length(github_url) <= 200);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS github_branch TEXT
    CHECK (github_branch IS NULL OR github_url IS NOT NULL AND github_branch <> '' AND octet_length(github_branch) <= 200);
COMMIT;
