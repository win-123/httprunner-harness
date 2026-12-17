export const API_ASSERTION_OPERATORS = Object.freeze([
  "eq", "ne", "gt", "ge", "lt", "le", "contains", "regex_match",
]);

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
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 1) {
      throw new Error("validate 第 " + (index + 1) + " 项必须且只能包含一个 HttpRunner 断言操作符。");
    }
    const [operator] = Object.keys(item);
    const args = item[operator];
    if (!API_ASSERTION_OPERATORS.includes(operator)) {
      throw new Error("validate 第 " + (index + 1) + " 项使用了当前编排器不支持的断言操作符：" + operator);
    }
    if (!Array.isArray(args) || args.length !== 2 || typeof args[0] !== "string" || !args[0].trim()) {
      throw new Error("validate 第 " + (index + 1) + " 项必须使用 [检查表达式, 期望值] 格式。");
    }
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
