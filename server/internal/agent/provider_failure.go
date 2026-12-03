package agent

import (
	"errors"
	"net"
	"regexp"
	"strings"
	"syscall"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	acp "github.com/JieWaZi/acp-go-sdk"
)

// NativeProviderFailureStatus maps an allowlisted native kind to its public status.
// Models are handled separately so preparation and execution can retain their meaning.
func NativeProviderFailureStatus(kind string) status_error.StatusError {
	switch kind {
	case constants.RuntimeACPProviderErrorKindNetworkError:
		return status_error.RuntimeNetworkError
	case constants.RuntimeACPProviderErrorKindTimeout:
		return status_error.OperationTimeout
	case constants.RuntimeACPProviderErrorKindQuotaExhausted:
		return status_error.RuntimeQuotaExhausted
	case constants.RuntimeACPProviderErrorKindRateLimit:
		return status_error.RuntimeRateLimited
	case constants.RuntimeACPProviderErrorKindAuthenticationFailed, "authentication", "authentication_lost":
		return status_error.RuntimeAuthRequired
	case constants.RuntimeACPProviderErrorKindOverloaded, constants.RuntimeACPProviderErrorKindServerError:
		return status_error.RuntimeUpstreamUnavailable
	case constants.RuntimeACPProviderErrorKindContextTooLarge:
		return status_error.RuntimeContextTooLarge
	default:
		return 0
	}
}

func nativeNetworkStatus(err error) status_error.StatusError {
	var network *net.OpError
	var dns *net.DNSError
	switch {
	case errors.Is(err, syscall.ETIMEDOUT):
		return status_error.OperationTimeout
	case errors.As(err, &network) && network != nil && network.Timeout(), errors.As(err, &dns) && dns != nil && dns.Timeout():
		return status_error.OperationTimeout
	case network != nil, dns != nil, errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.ECONNREFUSED),
		errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EHOSTUNREACH):
		return status_error.RuntimeNetworkError
	default:
		return 0
	}
}

// Native metadata is preferred. Some clients only retain a sanitized terminal
// RPC reason, so use narrow evidence from that reason when metadata is absent.
func safeNativeErrorKind(request *acp.RequestError) string {
	if request.Code == -32800 {
		return ""
	}
	data, _ := request.Data.(map[string]any)
	if data["code"] == constants.RuntimeACPProviderErrorKindModelNotFound || data["subreason"] == "model_not_in_accessible_catalog" {
		return constants.RuntimeACPProviderErrorKindModelNotFound
	}
	for _, key := range []string{"classification", constants.RuntimeACPMetaKeyErrorKind, "errorName", "code"} {
		value, _ := data[key].(string)
		switch kind := canonicalProviderFailureKind(value); kind {
		case "", "native_execution_failed":
			continue
		case constants.RuntimeACPProviderErrorKindRateLimit:
			// Some adapters classify any upstream 429 as rate limiting.
			// An explicit quota reason can narrow that broader category.
			if key == constants.RuntimeACPMetaKeyErrorKind && len(request.Message) <= 64<<10 && providerQuotaReason.MatchString(request.Message) {
				return constants.RuntimeACPProviderErrorKindQuotaExhausted
			}
			return kind
		default:
			return kind
		}
	}
	if request.Code == -32603 {
		if kind := providerFailureKindFromMessage(request.Message); kind != "" {
			return kind
		}
	}
	if data["classification"] == "native_execution_failed" || data[constants.RuntimeACPMetaKeyErrorKind] == "native_execution_failed" {
		return "native_execution_failed"
	}
	return ""
}

func canonicalProviderFailureKind(kind string) string {
	switch kind {
	case "provider.quota", "provider.free-limit", "provider.go-limit", "provider.chatgpt-limit", "provider.budget-limit", "provider.model-budget-limit", "insufficient_quota":
		return constants.RuntimeACPProviderErrorKindQuotaExhausted
	case "provider.rate-limit":
		return constants.RuntimeACPProviderErrorKindRateLimit
	case "provider.transport":
		return constants.RuntimeACPProviderErrorKindNetworkError
	case "provider.timeout", "request_timeout":
		return constants.RuntimeACPProviderErrorKindTimeout
	case "provider.internal":
		return constants.RuntimeACPProviderErrorKindServerError
	case "provider.auth":
		return constants.RuntimeACPProviderErrorKindAuthenticationFailed
	case "model_unavailable", "provider.no-route":
		return constants.RuntimeACPProviderErrorKindModelNotFound
	case "context_limit", "context_length_exceeded":
		return constants.RuntimeACPProviderErrorKindContextTooLarge
	case "session_missing", "session_restore_unverified", "native_execution_failed",
		constants.RuntimeACPProviderErrorKindModelNotFound, constants.RuntimeACPProviderErrorKindBillingError:
		return kind
	}
	if NativeProviderFailureStatus(kind) != 0 {
		return kind
	}
	return ""
}

var (
	providerQuotaReason    = regexp.MustCompile(`(?i)\b(?:insufficient[ _-](?:quota|credits?)|usage[ _-]limit[ _-](?:exceeded|reached)|quota[ _-](?:exceeded|exhausted)|credit balance (?:is )?too low|billing hard limit (?:has been )?reached)\b|\b(?:quota|usage limit|credits?|plan limit)\b[^\r\n]{0,48}\b(?:exhausted|depleted|exceeded|has been reached)\b|\b(?:exceeded|exhausted) your (?:(?:current|daily|weekly|monthly) )?quota\b|\bhit your (?:session |weekly |usage |plan |[0-9]+-hour )?limit\b`)
	providerRateReason     = regexp.MustCompile(`(?i)\b(?:rate[ _-]?limit(?:ed)?|too many requests)\b|\b(?:http(?:/[0-9.]+)?|status(?: code)?)\W{0,4}429\b`)
	providerTimeoutReason  = regexp.MustCompile(`(?i)\b(?:etimedout|i/o timeout|deadline (?:exceeded|has elapsed)|(?:request|connection|connect|gateway|read|write) (?:timed out|time[ -]?out))\b|\b(?:http(?:/[0-9.]+)?|status(?: code)?)\W{0,4}(?:408|504)\b`)
	providerNetworkReason  = regexp.MustCompile(`(?i)\b(?:econnreset|econnrefused|enotfound|eai_again|enetunreach|ehostunreach|connection (?:reset|refused)|network (?:error|is unreachable)|no route to host|no such host|dns error|socket hang up|getaddrinfo|fetch failed|failed to fetch|error sending request for url|stream disconnected before completion)\b`)
	providerUpstreamReason = regexp.MustCompile(`(?i)\b(?:model (?:is )?overloaded|service unavailable|bad gateway|upstream (?:request failed|service unavailable)|server (?:is )?overloaded)\b|\b(?:http(?:/[0-9.]+)?|status(?: code)?)\W{0,4}(?:500|502|503|529)\b`)
	providerContextReason  = regexp.MustCompile(`(?i)\b(?:context[ _-](?:window|length)[ _-]exceeded|exceeds? (?:the )?(?:available |maximum )?context (?:window|length|size))\b`)
	providerAuthReason     = regexp.MustCompile(`(?i)\b(?:invalid api key|api key (?:has )?expired|authentication required)\b|\b(?:http(?:/[0-9.]+)?|status(?: code)?)\W{0,4}401\b`)
	providerModelReason    = regexp.MustCompile(`(?i)\b(?:model[_ ]not[_ ]found|model_not_supported|no such model)\b`)
)

func providerFailureKindFromMessage(message string) string {
	if len(message) > 64<<10 {
		return ""
	}
	// A tool failure within an otherwise valid provider interaction belongs to
	// the tool. Do not turn it into a connection error for the model itself.
	if strings.Contains(strings.ToLower(message), "mcp tool") {
		return ""
	}
	switch {
	case providerQuotaReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindQuotaExhausted
	case providerRateReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindRateLimit
	case providerTimeoutReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindTimeout
	case providerNetworkReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindNetworkError
	case providerUpstreamReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindServerError
	case providerContextReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindContextTooLarge
	case providerAuthReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindAuthenticationFailed
	case providerModelReason.MatchString(message):
		return constants.RuntimeACPProviderErrorKindModelNotFound
	default:
		return ""
	}
}
