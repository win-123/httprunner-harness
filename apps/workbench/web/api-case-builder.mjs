// Assertion names and validate object shape are pinned to HttpRunner v5.0.0-250818.
export const API_ASSERTION_OPERATORS = Object.freeze(["eq","equals","equal","lt","less_than","le","less_or_equals","gt","greater_than","ge","greater_or_equals","ne","not_equal","str_eq","string_equals","len_eq","length_equals","length_equal","len_gt","count_gt","length_greater_than","len_ge","count_ge","length_greater_or_equals","len_lt","count_lt","length_less_than","len_le","count_le","length_less_or_equals","contains","contained_by","type_match","startswith","endswith","equal_fold","regex_match"]);

export function parseApiExtract(raw = "") {
  let value;
  try { value = typeof raw === "string" ? JSON.parse(raw || "{}") : raw; }
  catch (error) { throw new Error("响应提取 extract 必须是合法 JSON：" + error.message); }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("响应提取 extract 必须是 JSON 对象。");
  }
  for (const [variable, expression] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable) || typeof expression !== "string" || !expression.trim()) {
      throw new Error("extract 必须是变量名到非空响应表达式的 JSON 对象。");
    }
  }
  return value;
}

export function parseApiValidate(raw = "") {
  let value;
  try { value = typeof raw === "string" ? JSON.parse(raw || "[]") : raw; }
  catch (error) { throw new Error("响应断言 validate 必须是合法 JSON：" + error.message); }
  if (!Array.isArray(value)) throw new Error("响应断言 validate 必须是 JSON 数组。");
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("validate 第 " + (index + 1) + " 项必须是 HttpRunner Validator 对象。");
    }
    if (typeof item.check !== "string" || !item.check.trim()
      || typeof item.assert !== "string" || !API_ASSERTION_OPERATORS.includes(item.assert)
      || !Object.hasOwn(item, "expect")
      || (item.msg !== undefined && typeof item.msg !== "string")) {
      throw new Error("validate 第 " + (index + 1) + " 项必须是有效的 HttpRunner Validator 对象，包含有效的 check、assert、expect 字段；msg 可选。");
    }
    const extraKeys = Object.keys(item).filter(key => !["check", "assert", "expect", "msg"].includes(key));
    if (extraKeys.length) throw new Error("validate 第 " + (index + 1) + " 项包含未知字段：" + extraKeys.join(", "));
  }
  return value;
}

export function buildApiTestStep({ name, request, extract = {}, validate = [] }) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new TypeError("API 请求步骤必须包含 request 对象。");
  }
  const step = { name, request };
  const normalizedExtract = parseApiExtract(extract);
  const normalizedValidate = parseApiValidate(validate);
  if (Object.keys(normalizedExtract).length) step.extract = normalizedExtract;
  if (normalizedValidate.length) step.validate = normalizedValidate;
  return step;
}
