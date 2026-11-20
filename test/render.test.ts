import { test } from "node:test";
import assert from "node:assert/strict";
import { fixInlineMarkdown } from "../src/content/render.ts";

test("emphasis next to CJK text renders", () => {
  assert.equal(fixInlineMarkdown("看**注意：**这里"), "看<strong>注意：</strong>这里");
  assert.equal(fixInlineMarkdown("代码_分开_移动"), "代码<em>分开</em>移动");
  assert.equal(fixInlineMarkdown("这是**“引号”**的例子"), "这是<strong>“引号”</strong>的例子");
  assert.equal(fixInlineMarkdown("***两者***都"), "<strong><em>两者</em></strong>都");
});

test("code spans, identifiers, and plain asterisks stay", () => {
  for (const s of ["snake_case_name", "`_x_` 和 `a**b**`", "2 * 3 * 4", "转义 \\*不是\\* 强调", "[链接](https://a.com/x_y_z)"]) {
    assert.equal(fixInlineMarkdown(s), s, s);
  }
  assert.equal(fixInlineMarkdown("* 列表项 *强调*"), "* 列表项 <em>强调</em>");
});

test("reference links without definitions become links", () => {
  assert.equal(fixInlineMarkdown("见[“使用 pub 关键字”][pub]一节"), "见[“使用 pub 关键字”](#)一节");
  assert.equal(fixInlineMarkdown("`a[0][1]`"), "`a[0][1]`");
});

test("placeholders in angle brackets stay visible", () => {
  assert.equal(fixInlineMarkdown("标题为 \"DS Review — <experiment ID>:\""), "标题为 \"DS Review — &lt;experiment ID>:\"");
  assert.equal(fixInlineMarkdown("按 <kbd>Ctrl</kbd> 键<br>换行"), "按 <kbd>Ctrl</kbd> 键<br>换行");
  assert.equal(fixInlineMarkdown("\`<T>\` 与 a < b"), "\`<T>\` 与 a &lt; b");
});
