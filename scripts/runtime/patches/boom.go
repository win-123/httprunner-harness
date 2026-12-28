package cmd

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	boomer "github.com/myzhan/boomer"
	"github.com/spf13/cobra"

	hrp "github.com/httprunner/httprunner/v5"
)

type harnessBoomerStats struct {
	mu sync.Mutex
	stopping bool
	active int
	idle chan struct{}
	requests int64
	failures int64
	totalResponseTime int64
	minResponseTime int64
	maxResponseTime int64
	responseTimes map[string]int64
	requestsPerSecond map[string]int64
	failuresPerSecond map[string]int64
}

func newHarnessBoomerStats() *harnessBoomerStats {
	idle := make(chan struct{})
	close(idle)
	return &harnessBoomerStats{
		idle: idle,
		responseTimes: make(map[string]int64),
		requestsPerSecond: make(map[string]int64),
		failuresPerSecond: make(map[string]int64),
	}
}

func (s *harnessBoomerStats) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping { return false }
	if s.active == 0 { s.idle = make(chan struct{}) }
	s.active++
	return true
}

func (s *harnessBoomerStats) finish(elapsed int64, succeeded bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := strconv.FormatInt(time.Now().Unix(), 10)
	s.requests++
	s.totalResponseTime += elapsed
	if s.minResponseTime == 0 || elapsed < s.minResponseTime { s.minResponseTime = elapsed }
	if elapsed > s.maxResponseTime { s.maxResponseTime = elapsed }
	s.responseTimes[strconv.FormatInt(elapsed, 10)]++
	s.requestsPerSecond[now]++
	if !succeeded {
		s.failures++
		s.failuresPerSecond[now]++
	}
	s.active--
	if s.active == 0 { close(s.idle) }
}

func (s *harnessBoomerStats) release() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active--
	if s.active == 0 { close(s.idle) }
}

func (s *harnessBoomerStats) stop() {
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
}

func (s *harnessBoomerStats) wait() {
	s.mu.Lock()
	idle := s.idle
	s.mu.Unlock()
	<-idle
}

func (s *harnessBoomerStats) snapshot() map[string]interface{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	return map[string]interface{}{
		"num_requests": s.requests,
		"num_failures": s.failures,
		"total_response_time": s.totalResponseTime,
		"min_response_time": s.minResponseTime,
		"max_response_time": s.maxResponseTime,
		"response_times": s.responseTimes,
		"num_reqs_per_sec": s.requestsPerSecond,
		"num_fail_per_sec": s.failuresPerSecond,
	}
}

type harnessBoomerOutput struct { started chan struct{} }

func (o *harnessBoomerOutput) OnStart() { close(o.started) }

func (o *harnessBoomerOutput) OnEvent(data map[string]interface{}) {
	payload, err := json.Marshal(data)
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to encode Boomer metrics: %v\n", err)
		return
	}
	fmt.Fprintf(os.Stdout, "HTTPRUNNER_BOOMER_METRICS %s\n", payload)
}

func (o *harnessBoomerOutput) OnStop() {}

var (
	boomSpawnCount int
	boomSpawnRate float64
	boomRunTime int
	boomMaxRPS int
	boomLoopCount int
	boomRequestIncreaseRate string
	boomPrometheusGateway string
	boomAutoStart bool
)

var CmdBoom = &cobra.Command{
	Use:   "boom $path",
	Short: "Run an HttpRunner API testcase with Boomer load generation",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		signalContext, stopSignal := signal.NotifyContext(cmd.Context(), os.Interrupt, syscall.SIGTERM)
		defer stopSignal()
		runContext, cancelRun := context.WithCancel(signalContext)
		defer cancelRun()
		// The desktop process supervisor uses this stdin control message for a
		// graceful stop on Windows, where POSIX signals cannot be delivered.
		go func() {
			scanner := bufio.NewScanner(os.Stdin)
			for scanner.Scan() {
				if scanner.Text() == "HTTPRUNNER_HARNESS_STOP" {
					cancelRun()
					return
				}
			}
		}()
		if boomSpawnCount < 1 || boomSpawnCount > 100000 {
			return fmt.Errorf("spawn-count must be between 1 and 100000")
		}
		if boomSpawnRate <= 0 || math.IsNaN(boomSpawnRate) || math.IsInf(boomSpawnRate, 0) {
			return errors.New("spawn-rate must be a finite positive number")
		}
		if boomRunTime < 1 || boomRunTime > 86400 {
			return errors.New("run-time must be between 1 and 86400 seconds")
		}
		if boomLoopCount == 0 || boomLoopCount < -1 {
			return errors.New("loop-count must be -1 or a positive integer")
		}
		if boomMaxRPS < 0 {
			return errors.New("max-rps must not be negative")
		}
		if boomPrometheusGateway != "" {
			gateway, err := url.Parse(boomPrometheusGateway)
			if err != nil || (gateway.Scheme != "http" && gateway.Scheme != "https") || gateway.Host == "" || gateway.User != nil {
				return errors.New("prometheus-gateway must be a valid HTTP(S) URL without embedded credentials")
			}
		}

		// Load generation must not emit per-iteration HttpRunner analytics traffic.
		if err := os.Setenv("DISABLE_GA", "true"); err != nil {
			return fmt.Errorf("disable HttpRunner telemetry during load test: %w", err)
		}
		testcasePath := hrp.TestCasePath(filepath.Clean(args[0]))
		if _, err := os.Stat(string(testcasePath)); err != nil {
			return fmt.Errorf("load testcase %q: %w", args[0], err)
		}

		loadGenerator := boomer.NewStandaloneBoomer(boomSpawnCount, boomSpawnRate)
		if boomRequestIncreaseRate != "" {
			maxThreshold := int64(boomMaxRPS)
			if maxThreshold == 0 {
				maxThreshold = int64(^uint64(0) >> 1)
			}
			limiter, err := boomer.NewRampUpRateLimiter(maxThreshold, boomRequestIncreaseRate, time.Second)
			if err != nil {
				return fmt.Errorf("invalid request-increase-rate: %w", err)
			}
			loadGenerator.SetRateLimiter(limiter)
		} else if boomMaxRPS > 0 {
			loadGenerator.SetRateLimiter(boomer.NewStableRateLimiter(int64(boomMaxRPS), time.Second))
		}
		started := make(chan struct{})
		loadGenerator.AddOutput(&harnessBoomerOutput{started: started})
		if boomPrometheusGateway != "" {
			loadGenerator.AddOutput(boomer.NewPrometheusPusherOutput(boomPrometheusGateway, "httprunner-harness"))
		}

		var iterations int64
		stats := newHarnessBoomerStats()
		task := &boomer.Task{
			Name:   filepath.Base(args[0]),
			Weight: 1,
			Fn: func() {
				if !stats.begin() { return }
				recorded := false
				defer func() { if !recorded { stats.release() } }()
				if boomLoopCount > 0 {
					current := atomic.AddInt64(&iterations, 1)
					if current > int64(boomLoopCount) {
						atomic.AddInt64(&iterations, -1)
						time.Sleep(10 * time.Millisecond)
						return
					}
				}
				started := time.Now()
				runner := hrp.NewRunner(nil).SetClientTransport(boomSpawnCount*2, false, false)
				defer runner.StopSignalNotifications()
				err := runner.Run(&testcasePath)
				elapsed := time.Since(started).Milliseconds()
				stats.finish(elapsed, err == nil)
				recorded = true
				if err != nil {
					loadGenerator.RecordFailure("API", filepath.Base(args[0]), elapsed, err.Error())
				} else {
					loadGenerator.RecordSuccess("API", filepath.Base(args[0]), elapsed, 0)
				}
			},
		}

		done := make(chan struct{})
		go func() {
			loadGenerator.Run(task)
			close(done)
		}()
		select {
		case <-started:
		case <-done:
			return errors.New("Boomer stopped before startup")
		case <-runContext.Done():
			// Continue into the common shutdown path so even an early graceful
			// stop emits the final cumulative metrics snapshot.
		case <-time.After(30 * time.Second):
			stats.stop()
			loadGenerator.Quit()
			return errors.New("Boomer did not initialize within 30 seconds")
		}
		runStarted := time.Now()
		timer := time.NewTimer(time.Duration(boomRunTime) * time.Second)
		select {
		case <-timer.C:
		case <-runContext.Done():
		}
		runDuration := time.Since(runStarted).Seconds()
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		stats.stop()
		loadGenerator.Quit()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			return errors.New("Boomer did not shut down within 30 seconds")
		}
		stats.wait()
		finalMetrics, err := json.Marshal(map[string]interface{}{
			"final": true,
			"user_count": boomSpawnCount,
			"duration_seconds": runDuration,
			"stats_total": stats.snapshot(),
		})
		if err != nil { return fmt.Errorf("encode final Boomer metrics: %w", err) }
		fmt.Fprintf(os.Stdout, "HTTPRUNNER_BOOMER_METRICS %s\n", finalMetrics)
		if err := runContext.Err(); err != nil {
			return err
		}
		return nil
	},
}

func init() {
	CmdBoom.Flags().BoolVar(&boomAutoStart, "auto-start", false, "start the standalone Boomer load test immediately")
	CmdBoom.Flags().IntVar(&boomSpawnCount, "spawn-count", 1, "number of concurrent virtual users")
	CmdBoom.Flags().Float64Var(&boomSpawnRate, "spawn-rate", 1, "virtual users to spawn per second")
	CmdBoom.Flags().IntVar(&boomRunTime, "run-time", 60, "load test duration in seconds")
	CmdBoom.Flags().IntVar(&boomMaxRPS, "max-rps", 0, "maximum requests per second")
	CmdBoom.Flags().IntVar(&boomLoopCount, "loop-count", -1, "maximum testcase iterations across all virtual users; -1 is unlimited")
	CmdBoom.Flags().StringVar(&boomRequestIncreaseRate, "request-increase-rate", "", "ramp-up request rate, for example 100/1s")
	CmdBoom.Flags().StringVar(&boomPrometheusGateway, "prometheus-gateway", "", "Prometheus Pushgateway URL")
}
