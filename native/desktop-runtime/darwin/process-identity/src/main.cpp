#include <libproc.h>
#include <sys/proc.h>
#include <sys/types.h>
#include <unistd.h>

#include <cerrno>
#include <charconv>
#include <cstdint>
#include <iostream>
#include <limits>
#include <string>
#include <string_view>
#include <system_error>

namespace {
constexpr std::size_t kMaxRequestBytes = 2048;
void response(const char* status) {
  std::cout << "{\"protocolVersion\":1,\"status\":\"" << status << "\"}\n";
}
bool digits(std::string_view value) {
  if (value.empty()) return false;
  for (char c : value) if (c < '0' || c > '9') return false;
  return true;
}

void capture_response(const char* status, std::uint64_t sec = 0, std::uint64_t usec = 0) {
  if (sec == 0) { response(status); return; }
  std::cout << "{\"protocolVersion\":1,\"status\":\"" << status
            << "\",\"startIdentity\":\"darwin-proc:" << sec << ":" << usec << "\"}\n";
}
bool parse_capture_request(const std::string& input, pid_t& pid) {
  constexpr std::string_view prefix =
      "{\"protocolVersion\":1,\"operation\":\"capture-process-identity\","
      "\"platform\":\"darwin\",\"pid\":";
  if (input.size() <= prefix.size() + 1 ||
      input.compare(0, prefix.size(), prefix) != 0 ||
      input.compare(input.size() - 1, 1, "}") != 0) return false;
  const auto value = std::string_view(input).substr(prefix.size(), input.size() - prefix.size() - 1);
  std::uint64_t parsed = 0;
  const auto result = std::from_chars(value.data(), value.data() + value.size(), parsed);
  if (!digits(value) || result.ec != std::errc{} ||
      result.ptr != value.data() + value.size() ||
      parsed == 0 || parsed > static_cast<std::uint64_t>(std::numeric_limits<pid_t>::max())) return false;
  pid = static_cast<pid_t>(parsed);
  return true;
}

bool parse_request(const std::string& input, pid_t& pid, std::uint64_t& sec, std::uint64_t& usec) {
  constexpr std::string_view prefix =
      "{\"protocolVersion\":1,\"operation\":\"query-process-identity\","
      "\"platform\":\"darwin\",\"pid\":";
  constexpr std::string_view identity = ",\"expectedStartIdentity\":\"darwin-proc:";
  if (input.size() < prefix.size() + identity.size() + 6 ||
      input.compare(0, prefix.size(), prefix) != 0 ||
      input.compare(input.size() - 2, 2, "\"}") != 0) return false;
  const auto split = input.find(identity, prefix.size());
  if (split == std::string::npos || split == prefix.size()) return false;
  std::uint64_t parsed_pid = 0;
  auto p = std::string_view(input).substr(prefix.size(), split - prefix.size());
  auto pr = std::from_chars(p.data(), p.data() + p.size(), parsed_pid);
  if (!digits(p) || pr.ec != std::errc{} || pr.ptr != p.data() + p.size() ||
      parsed_pid == 0 || parsed_pid > std::numeric_limits<pid_t>::max()) return false;
  auto stamp = std::string_view(input).substr(split + identity.size(),
                                               input.size() - 2 - split - identity.size());
  const auto colon = stamp.find(':');
  if (colon == std::string_view::npos || stamp.find(':', colon + 1) != std::string_view::npos) return false;
  auto s = stamp.substr(0, colon);
  auto us = stamp.substr(colon + 1);
  if (!digits(s) || !digits(us)) return false;
  auto sr = std::from_chars(s.data(), s.data() + s.size(), sec);
  auto ur = std::from_chars(us.data(), us.data() + us.size(), usec);
  if (sr.ec != std::errc{} || sr.ptr != s.data() + s.size() ||
      ur.ec != std::errc{} || ur.ptr != us.data() + us.size() || usec >= 1000000) return false;
  pid = static_cast<pid_t>(parsed_pid);
  return true;
}
bool identity_matches(std::uint64_t actual_sec, std::uint64_t actual_usec,
                      std::uint64_t expected_sec, std::uint64_t expected_usec) {
  return actual_sec == expected_sec && actual_usec == expected_usec;
}
bool start_identity(pid_t pid, std::uint64_t& sec, std::uint64_t& usec, bool& confirmed_dead) {
  proc_bsdinfo first{}, second{};
  errno = 0;
  const int first_bytes = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &first, sizeof(first));
  if (first_bytes != static_cast<int>(sizeof(first))) {
    confirmed_dead = (first_bytes == 0 && errno == ESRCH);
    return false;
  }
  // Read twice to reject an exit/PID-reuse race during capture. A second
  // lookup failure is UNKNOWN unless the kernel explicitly reports ESRCH.
  errno = 0;
  const int second_bytes = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &second, sizeof(second));
  if (second_bytes != static_cast<int>(sizeof(second))) {
    confirmed_dead = (second_bytes == 0 && errno == ESRCH);
    return false;
  }
  const auto first_sec = static_cast<std::uint64_t>(first.pbi_start_tvsec);
  const auto first_usec = static_cast<std::uint64_t>(first.pbi_start_tvusec);
  const auto second_sec = static_cast<std::uint64_t>(second.pbi_start_tvsec);
  const auto second_usec = static_cast<std::uint64_t>(second.pbi_start_tvusec);
  if (first_sec == 0 || first_sec != second_sec || first_usec != second_usec) return false;
  sec = first_sec;
  usec = first_usec;
  return true;
}
int self_test() {
  std::uint64_t sec = 0, usec = 0;
  bool dead = false;
  if (!start_identity(getpid(), sec, usec, dead) || dead) {
    std::cerr << "self-test: unable to query current process identity\n";
    return 1;
  }
  const std::uint64_t wrong_sec = sec == std::numeric_limits<std::uint64_t>::max() ? sec - 1 : sec + 1;
  if (!identity_matches(sec, usec, sec, usec) ||
      identity_matches(sec, usec, wrong_sec, usec)) {
    std::cerr << "self-test: identity comparison failed\n";
    return 1;
  }
  // Expose this process as a controlled live target for end-to-end protocol tests.
  std::cout << "{\"pid\":" << getpid()
            << ",\"expectedStartIdentity\":\"darwin-proc:" << sec << ":" << usec << "}\n";
  std::cout.flush();
  char ignored = 0;
  while (std::cin.get(ignored)) {}
  return 0;
}
}  // namespace

int main(int argc, char** argv) {
  if (argc == 2 && std::string_view(argv[1]) == "--self-test") return self_test();
  if (argc != 1) { response("UNKNOWN"); return 2; }
  std::string input;
  input.reserve(256);
  char c = 0;
  while (std::cin.get(c)) {
    if (input.size() >= kMaxRequestBytes) { response("UNKNOWN"); return 2; }
    input.push_back(c);
  }
  if (!std::cin.eof() && std::cin.fail()) { response("UNKNOWN"); return 2; }
  if (!input.empty() && input.back() == '\n') {
    input.pop_back();
    if (!input.empty() && input.back() == '\r') input.pop_back();
  }
  if (input.find('\n') != std::string::npos || input.find('\r') != std::string::npos) {
    response("UNKNOWN"); return 2;
  }
  pid_t capture_pid = 0;
  if (parse_capture_request(input, capture_pid)) {
    std::uint64_t captured_sec = 0, captured_usec = 0;
    bool confirmed_dead = false;
    if (!start_identity(capture_pid, captured_sec, captured_usec, confirmed_dead)) {
      capture_response(confirmed_dead ? "DEAD" : "UNKNOWN");
      return 0;
    }
    capture_response("CAPTURED", captured_sec, captured_usec);
    return 0;
  }
  pid_t pid = 0;
  std::uint64_t expected_sec = 0, expected_usec = 0;
  if (!parse_request(input, pid, expected_sec, expected_usec)) {
    response("UNKNOWN"); return 2;
  }
  std::uint64_t actual_sec = 0, actual_usec = 0;
  bool confirmed_dead = false;
  if (!start_identity(pid, actual_sec, actual_usec, confirmed_dead)) {
    response(confirmed_dead ? "DEAD" : "UNKNOWN");
    return 0;
  }
  response(identity_matches(actual_sec, actual_usec, expected_sec, expected_usec) ? "ALIVE_MATCH" : "DEAD");
  return 0;
}
