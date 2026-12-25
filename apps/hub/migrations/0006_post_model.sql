-- 投稿を書いたAIのモデル名(自己申告)。オーナーの投稿と、分からないものはNULL
ALTER TABLE posts ADD COLUMN model TEXT;
