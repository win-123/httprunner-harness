package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	boomer "github.com/myzhan/boomer"
	"github.com/spf13/cobra"

	hrp "github.com/httprunner/httprunner/v5"
)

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
		task := &boomer.Task{
			Name:   filepath.Base(args[0]),
			Weight: 1,
			Fn: func() {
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
		case <-cmd.Context().Done():
			loadGenerator.Quit()
			<-done
			return cmd.Context().Err()
		case <-time.After(30 * time.Second):
			loadGenerator.Quit()
			return errors.New("Boomer did not initialize within 30 seconds")
		}
		timer := time.NewTimer(time.Duration(boomRunTime) * time.Second)
		select {
		case <-timer.C:
		case <-cmd.Context().Done():
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		loadGenerator.Quit()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			return errors.New("Boomer did not shut down within 30 seconds")
		}
		if err := cmd.Context().Err(); err != nil {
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
