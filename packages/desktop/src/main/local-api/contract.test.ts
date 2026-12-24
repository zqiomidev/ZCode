import { describe, expect, it } from "vitest";

import { desktopLocalApiModule } from "./module.js";

// 契约测试只 import contract 与 module，不知道实现是谁；同一份测试应同时跑真实现与跨进程代理。
describe("desktop-local-api contract", () => {
  it("declares its module manifest", () => {
    expect(desktopLocalApiModule.id).toBe("desktop-local-api");
  });
});
