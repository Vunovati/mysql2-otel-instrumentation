import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { defaultMaskingHook, getSpanName } from "../../src/sanitizer.js";

describe("defaultMaskingHook", () => {
  it("replaces integer literals with ?", () => {
    assert.equal(
      defaultMaskingHook("SELECT * FROM users WHERE id = 42"),
      "SELECT * FROM users WHERE id = ?"
    );
  });

  it("replaces single-quoted strings with ?", () => {
    assert.equal(
      defaultMaskingHook("SELECT * FROM users WHERE name = 'alice'"),
      "SELECT * FROM users WHERE name = ?"
    );
  });

  it("replaces double-quoted strings with ?", () => {
    assert.equal(
      defaultMaskingHook('SELECT * FROM users WHERE name = "alice"'),
      "SELECT * FROM users WHERE name = ?"
    );
  });

  it("replaces multiple values", () => {
    assert.equal(
      defaultMaskingHook("INSERT INTO users (id, name) VALUES (1, 'bob')"),
      "INSERT INTO users (id, name) VALUES (?, ?)"
    );
  });

  it("handles escaped quotes inside strings", () => {
    assert.equal(
      defaultMaskingHook("SELECT * FROM users WHERE name = 'it\\'s'"),
      "SELECT * FROM users WHERE name = ?"
    );
  });

  it("returns empty string unchanged", () => {
    assert.equal(defaultMaskingHook(""), "");
  });

  it("returns query with no literals unchanged", () => {
    assert.equal(
      defaultMaskingHook("SELECT * FROM users"),
      "SELECT * FROM users"
    );
  });
});

describe("getSpanName", () => {
  it("returns first word of SQL statement", () => {
    assert.equal(getSpanName("SELECT * FROM users"), "SELECT");
  });

  it("returns first word for INSERT", () => {
    assert.equal(
      getSpanName("INSERT INTO users (name) VALUES ('a')"),
      "INSERT"
    );
  });

  it("returns entire string if no spaces", () => {
    assert.equal(getSpanName("PING"), "PING");
  });

  it("returns undefined for undefined input", () => {
    assert.equal(getSpanName(undefined), undefined);
  });

  it("returns empty string for empty input", () => {
    assert.equal(getSpanName(""), "");
  });
});
