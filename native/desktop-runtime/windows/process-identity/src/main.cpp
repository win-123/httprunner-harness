#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <charconv>
#include <cstdint>
#include <iostream>
#include <limits>
#include <string>
#include <string_view>
#include <system_error>

namespace {
constexpr std::size_t kMaxRequestBytes = 2048;

void write_response(const char* status) {
  std::cout << "{\"protocolVersion\":1,\"status\":\"" << status << "\"}\n";
}


void write_capture_response(const char* status, ULONGLONG identity = 0) {
  if (identity == 0) { write_response(status); return; }
  std::cout << "{\"protocolVersion\":1,\"status\":\"" << status
            << "\",\"startIdentity\":\"win-filetime:" << identity << "\"}\n";
}
bool parse_capture_request(const std::string& input, DWORD& pid) {
  constexpr std::string_view prefix =
      "{\"protocolVersion\":1,\"operation\":\"capture-process-identity\","
      "\"platform\":\"win32\",\"pid\":";
  if (input.size() <= prefix.size() + 1 ||
      input.compare(0, prefix.size(), prefix) != 0 ||
      input.compare(input.size() - 1, 1, "}") != 0) return false;
  const auto value = std::string_view(input).substr(prefix.size(), input.size() - prefix.size() - 1);
  std::uint64_t parsed = 0;
  const auto result = std::from_chars(value.data(), value.data() + value.size(), parsed);
  if (result.ec != std::errc{} || result.ptr != value.data() + value.size() ||
      parsed == 0 || parsed > std::numeric_limits<DWORD>::max()) return false;
  pid = static_cast<DWORD>(parsed);
  return true;
}

bool parse_request(const std::string& input, DWORD& pid, ULONGLONG& expected_start) {
  constexpr std::string_view prefix =
      "{\"protocolVersion\":1,\"operation\":\"query-process-identity\","
      "\"platform\":\"win32\",\"pid\":";
  constexpr std::string_view identity_prefix =
      ",\"expectedStartIdentity\":\"win-filetime:";
  if (input.size() <= prefix.size() + identity_prefix.size() + 3 ||
      input.compare(0, prefix.size(), prefix) != 0 ||
      input.compare(input.size() - 2, 2, "\"}") != 0) {
    return false;
  }

  const std::size_t pid_start = prefix.size();
  const std::size_t identity_pos = input.find(identity_prefix, pid_start);
  if (identity_pos == std::string::npos || identity_pos == pid_start) return false;

  std::uint64_t parsed_pid = 0;
  const char* pid_begin = input.data() + pid_start;
  const char* pid_end = input.data() + identity_pos;
  const auto pid_result = std::from_chars(pid_begin, pid_end, parsed_pid);
  if (pid_result.ec != std::errc{} || pid_result.ptr != pid_end ||
      parsed_pid == 0 || parsed_pid > std::numeric_limits<DWORD>::max()) {
    return false;
  }

  const std::size_t start_begin = identity_pos + identity_prefix.size();
  const std::size_t start_end = input.size() - 2;
  if (start_begin >= start_end || start_end - start_begin > 20) return false;
  for (std::size_t i = start_begin; i < start_end; ++i) {
    if (input[i] < '0' || input[i] > '9') return false;
  }

  ULONGLONG parsed_start = 0;
  const char* start_ptr = input.data() + start_begin;
  const char* end_ptr = input.data() + start_end;
  const auto start_result = std::from_chars(start_ptr, end_ptr, parsed_start);
  if (start_result.ec != std::errc{} || start_result.ptr != end_ptr) return false;

  pid = static_cast<DWORD>(parsed_pid);
  expected_start = parsed_start;
  return true;
}

bool query_creation_time(HANDLE process, ULONGLONG& creation_time) {
  FILETIME creation{}, exit{}, kernel{}, user{};
  if (!GetProcessTimes(process, &creation, &exit, &kernel, &user)) return false;
  ULARGE_INTEGER value{};
  value.LowPart = creation.dwLowDateTime;
  value.HighPart = creation.dwHighDateTime;
  creation_time = value.QuadPart;
  return true;
}

int self_test(bool wait_for_parent) {
  ULONGLONG start = 0;
  if (!query_creation_time(GetCurrentProcess(), start) || start == 0) return 2;
  std::cout << "{\"pid\":" << GetCurrentProcessId()
            << ",\"expectedStartIdentity\":\"win-filetime:" << start << "\"}\n";
  std::cout.flush();
  if (wait_for_parent) {
    // Keep this process alive while the smoke test queries its PID and start time.
    // The parent closes stdin after all identity assertions are complete.
    char ignored = 0;
    while (std::cin.get(ignored)) {}
    return 0;
  }
  // Exercise the Windows STILL_ACTIVE (259) exit-code ambiguity.
  return 259;
}
}  // namespace


int contain_process_tree() {
  std::string input;
  input.reserve(32);
  char ch = 0;
  while (std::cin.get(ch)) {
    if (input.size() >= 32) {
      write_response("UNKNOWN");
      return 2;
    }
    input.push_back(ch);
  }
  if (!std::cin.eof() && std::cin.fail()) {
    write_response("UNKNOWN");
    return 2;
  }
  if (!input.empty() && input.back() == '\\n') input.pop_back();
  std::uint64_t parsed_pid = 0;
  const auto result = std::from_chars(input.data(), input.data() + input.size(), parsed_pid);
  if (result.ec != std::errc{} || result.ptr != input.data() + input.size() ||
      parsed_pid == 0 || parsed_pid > std::numeric_limits<DWORD>::max()) {
    write_response("UNKNOWN");
    return 2;
  }

  HANDLE job = CreateJobObjectW(nullptr, nullptr);
  if (job == nullptr) {
    write_response("UNKNOWN");
    return 0;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                               &limits, sizeof(limits))) {
    CloseHandle(job);
    write_response("UNKNOWN");
    return 0;
  }
  HANDLE target = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE |
                                  PROCESS_QUERY_LIMITED_INFORMATION,
                              FALSE, static_cast<DWORD>(parsed_pid));
  if (target == nullptr) {
    CloseHandle(job);
    write_response("UNKNOWN");
    return 0;
  }
  const BOOL assigned = AssignProcessToJobObject(job, target);
  CloseHandle(target);
  if (!assigned) {
    CloseHandle(job);
    write_response("UNKNOWN");
    return 0;
  }
  std::cout << "{\\"protocolVersion\\":1,\\"status\\":\\"ASSIGNED\\"}\\n";
  std::cout.flush();
  // Keep the Job Object handle alive until the supervisor closes this pipe.
  // Closing the final job handle terminates the root process and all descendants.
  char ignored = 0;
  while (std::cin.get(ignored)) {}
  CloseHandle(job);
  return 0;
}

int main(int argc, char** argv) {
  if (argc == 2 && std::string_view(argv[1]) == "--contain-process-tree") return contain_process_tree();\n  if (argc == 2 && std::string_view(argv[1]) == "--self-test") return self_test(true);
  if (argc == 2 && std::string_view(argv[1]) == "--self-test-exit-259") return self_test(false);
  if (argc != 1) {
    write_response("UNKNOWN");
    return 2;
  }

  std::string input;
  input.reserve(256);
  char ch = 0;
  while (std::cin.get(ch)) {
    if (input.size() >= kMaxRequestBytes) {
      write_response("UNKNOWN");
      return 2;
    }
    input.push_back(ch);
  }
  if (!std::cin.eof() && std::cin.fail()) {
    write_response("UNKNOWN");
    return 2;
  }
  // Consume exactly one request per process. Accept LF or CRLF, but reject
  // embedded newlines and any trailing second request/data.
  if (!input.empty() && input.back() == '\n') {
    input.pop_back();
    if (!input.empty() && input.back() == '\r') input.pop_back();
  }
  if (input.find('\n') != std::string::npos ||
      input.find('\r') != std::string::npos) {
    write_response("UNKNOWN");
    return 2;
  }

  DWORD capture_pid = 0;
  if (parse_capture_request(input, capture_pid)) {
    HANDLE target = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, capture_pid);
    if (target == nullptr) {
      write_capture_response(GetLastError() == ERROR_INVALID_PARAMETER ? "DEAD" : "UNKNOWN");
      return 0;
    }
    ULONGLONG captured = 0;
    const bool ok = query_creation_time(target, captured) && captured != 0;
    const DWORD wait_result = WaitForSingleObject(target, 0);
    CloseHandle(target);
    if (!ok || wait_result != WAIT_TIMEOUT) {
      write_capture_response(wait_result == WAIT_OBJECT_0 ? "DEAD" : "UNKNOWN");
      return 0;
    }
    write_capture_response("CAPTURED", captured);
    return 0;
  }

  DWORD pid = 0;
  ULONGLONG expected_start = 0;
  if (!parse_request(input, pid, expected_start)) {
    write_response("UNKNOWN");
    return 2;
  }

  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid);
  if (process == nullptr) {
    const DWORD error = GetLastError();
    if (error == ERROR_INVALID_PARAMETER) {
      write_response("DEAD");
      return 0;
    }
    write_response("UNKNOWN");
    return 0;
  }

  ULONGLONG actual_start = 0;
  const bool queried = query_creation_time(process, actual_start);
  if (!queried || actual_start == 0) {
    CloseHandle(process);
    write_response("UNKNOWN");
    return 0;
  }

  // WaitForSingleObject distinguishes a signaled process object from a live
  // process without relying on GetExitCodeProcess's STILL_ACTIVE (259) value,
  // which can also be an application's actual exit code.
  const DWORD wait_result = WaitForSingleObject(process, 0);
  if (wait_result == WAIT_OBJECT_0) {
    CloseHandle(process);
    write_response("DEAD");
    return 0;
  }
  if (wait_result != WAIT_TIMEOUT) {
    CloseHandle(process);
    write_response("UNKNOWN");
    return 0;
  }

  CloseHandle(process);
  write_response(actual_start == expected_start ? "ALIVE_MATCH" : "DEAD");
  return 0;
}
