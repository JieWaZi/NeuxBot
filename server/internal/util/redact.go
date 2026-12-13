package util

import (
	"regexp"
	"strings"
)

var privateHeader = regexp.MustCompile(`(?i)(["']?(?:authorization|proxy-authorization|cookie|set-cookie)["']?[ \t]*[:=])[^\r\n]+`)
var bearer = regexp.MustCompile(`(?i)(bearer[ \t]+)[^ \t\r\n,;"']+`)
var quotedCredential = regexp.MustCompile(`(?i)(["']?(?:x[-_ ]?api[-_ ]?key|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|password|secret)["']?[ \t]*[=:][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|["'][^\r\n]*)`)
var credential = regexp.MustCompile(`(?i)(["']?(?:x[-_ ]?api[-_ ]?key|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|password|secret)["']?[ \t]*[=:][ \t]*)[^ \t\r\n,;"']+`)
var token = regexp.MustCompile("(?i)(?:sk-(?:proj-|ant-)?[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{12,}|github_pat_[a-z0-9_]{12,}|akia[a-z0-9]{16}|eyj[a-z0-9_\\-]+\\.[a-z0-9_\\-]+\\.[a-z0-9_\\-]+)")

// RedactCredentials 删除支持识别的常见凭证。包含私钥区块的内容整体跳过。
func RedactCredentials(text string) string {
	if strings.Contains(text, "PRIVATE KEY-----") {
		return ""
	}
	text = privateHeader.ReplaceAllString(text, "${1} [已脱敏]")
	text = quotedCredential.ReplaceAllString(text, "${1}[已脱敏]")
	text = bearer.ReplaceAllString(text, "${1}[已脱敏]")
	text = credential.ReplaceAllString(text, "${1}[已脱敏]")
	return token.ReplaceAllString(text, "[已脱敏]")
}
