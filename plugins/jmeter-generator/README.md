# JMeter generator plugin

This optional plugin imports Apache JMeter `.jmx` test plans and generates HttpRunner v5 testcase YAML and JSON. HttpRunner remains the execution engine; this plugin does not run JMeter load tests.

## Initial supported conversion

- HTTP Request samplers: protocol, host, port, path, method, query/form arguments and raw request body.
- HTTP Header Manager, with credential-bearing and transport-managed headers omitted and reported.
- Basic ResponseAssertion mappings for equality and contains checks.
- JSON PostProcessor reference names and JSONPath extraction.
- One HttpRunner testcase per imported JMX plan, with both YAML and JSON output.

## Important compatibility boundary

JMeter is a load/performance testing tool. HttpRunner testcase execution is not equivalent to JMeter load generation. Thread groups, concurrency, loops, timers, controllers, CSV data sets, JSR223 scripts, assertions using regular expressions, and non-HTTP samplers are not reproduced as load-test semantics. They are reported as warnings or require manual redesign. Do not use generated HttpRunner tests as a substitute for JMeter throughput/load testing.

The importer does not execute embedded scripts, read external files, resolve JMeter variables, or import credentials. Review generated cases and warnings before saving or running them.

## Current status

The converter is a standalone plugin module with unit fixtures. Workbench import UI, batch file selection, field-level preview/redaction, destination selection, and full real-engine acceptance remain separate follow-up tasks.
