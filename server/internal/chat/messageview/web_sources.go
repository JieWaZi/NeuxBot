package messageview

import (
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
)

const maxToolSources = 12

var webURLPattern = regexp.MustCompile(`(?i)https?://[^\s<>"'\\\x60]+`)
var webDomainPattern = regexp.MustCompile(`(?i)^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$`)
var privateWebPath = regexp.MustCompile(`(?i)(?:^|/)(?:api[-_]?key|tokens?|auth|oauth|login|password|secret|sessions?|reset|invite|sign(?:ature|in)|credentials?)(?:[/=;._-]|$)|[a-zA-Z0-9]{40,}`)

// safeSourceURL 只公开来自工具的网页地址，丢弃用户信息、查询参数和片段。
// 不对来源做 DNS 探测，也不将本机、局域网或疑似凭据链接作为公开来源。
func safeSourceURL(raw string) string {
	if len(raw) > 4096 || strings.Contains(raw, "\\") {
		return ""
	}
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Opaque != "" {
		return ""
	}
	if port := u.Port(); port != "" {
		value, err := strconv.ParseUint(port, 10, 16)
		if err != nil || value == 0 {
			return ""
		}
	}
	host := strings.ToLower(u.Hostname())
	if addr, err := netip.ParseAddr(host); err == nil {
		addr = addr.Unmap()
		if !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.Zone() != "" {
			return ""
		}
	} else if len(host) > 253 || !webDomainPattern.MatchString(host) ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".internal") {
		return ""
	}
	if util.RedactCredentials(host) != host || util.RedactCredentials(u.Path) != u.Path ||
		privateWebPath.MatchString(u.Path) || strings.ContainsAny(u.Path, "\\?#%") || strings.IndexFunc(u.Path, unicode.IsControl) >= 0 {
		return ""
	}
	u.Host = strings.ToLower(u.Host)
	u.User, u.RawQuery, u.ForceQuery, u.Fragment, u.RawFragment = nil, "", false, "", ""
	if result := u.String(); len(result) <= 1024 {
		return result
	}
	return ""
}

func webTool(data map[string]any) bool {
	switch displayToolAction(data) {
	case constants.MessageToolActionSearchWeb, constants.MessageToolActionFetchWeb:
		return true
	case constants.MessageToolActionCallService:
		_, name := mcpServiceAndTool(data, displayToolName(data))
		switch strings.ToLower(name) {
		case "web_search", "websearch", "search_web", "web_fetch", "webfetch", "fetch_web":
			return true
		}
	}
	return false
}

// webResultSources 在已确认的网络工具返回值中只读取来源字段和文本块中的显式链接。
// 结果正文、工具内部元数据和无关字段不进入实时展示状态。
func webResultSources(data any) []string {
	var sources []string
	remaining, bytes := 256, 64<<10
	var collect func(any, int)
	collect = func(item any, depth int) {
		if depth > 8 || remaining <= 0 || bytes <= 0 || len(sources) >= maxToolSources {
			return
		}
		remaining--
		switch v := item.(type) {
		case map[string]any:
			if tracePrivate.MatchString(firstDisplayString(v, "type")) {
				return
			}
			for _, key := range []string{"url", "uri", "href", "link", "urls", "sources", "source", "citations", "citation", "url_citation", "urlCitation", "annotations", "results", "links", "items", "result", "resource", "structuredContent", "content", "text", "action", "query", "queries", "arguments"} {
				if child, ok := v[key]; ok {
					collect(child, depth+1)
				}
			}
		case []any:
			for _, child := range v {
				if remaining <= 0 || bytes <= 0 || len(sources) >= maxToolSources {
					break
				}
				collect(child, depth+1)
			}
		case string:
			size := min(len(v), bytes)
			bytes -= size
			for _, pos := range webURLPattern.FindAllStringIndex(v[:size], maxToolSources*2) {
				if pos[1] == size && size < len(v) {
					continue
				}
				source := safeSourceURL(strings.TrimRight(v[pos[0]:pos[1]], ".,);]}。，；）"))
				if source != "" && !slices.Contains(sources, source) {
					sources = append(sources, source)
					if len(sources) == maxToolSources {
						break
					}
				}
			}
		}
	}
	collect(data, 0)
	return sources
}

func withToolSources(summary *ToolSafeSummary, groups ...[]string) *ToolSafeSummary {
	var sources []string
	for _, group := range groups {
		for _, source := range group {
			if len(sources) < maxToolSources && !slices.Contains(sources, source) {
				sources = append(sources, source)
			}
		}
	}
	if len(sources) == 0 {
		return summary
	}
	var out ToolSafeSummary
	if summary != nil {
		out = *summary
	}
	out.Sources = sources
	if out.Domain == "" {
		out.Domain, _ = safeURLDomain(sources[0])
	}
	return &out
}
