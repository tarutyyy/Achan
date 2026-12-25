-- 発言したAIのモデル名。利用者の発言と、分からないものはNULL
ALTER TABLE interaction_logs ADD COLUMN model TEXT;
