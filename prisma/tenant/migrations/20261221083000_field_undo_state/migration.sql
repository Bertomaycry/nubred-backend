-- Previous field state, restored when the reviewer clicks Undo.
ALTER TABLE "field_values" ADD COLUMN "undoState" JSONB;
