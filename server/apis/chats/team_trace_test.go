package chats

import (
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestTraceThreadMemberRequiresReadySnapshotAndMatchingChat(t *testing.T) {
	db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "thread.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	store := controllers.NewChannelThreadController(db.DB)
	ready := int64(100)
	for _, id := range []string{"ready", "pending", "automatic"} {
		thread := models.ChannelThread{ID: id, ChannelID: "team", LeadChatID: id, LeadWakerID: "actor", ReadyAt: &ready}
		if id == "pending" {
			thread.ReadyAt = nil
		}
		if id == "automatic" {
			thread.AutomaticRunID = "run"
		}
		if err := db.DB.Create(&thread).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.DB.Create(&models.ChannelThreadMember{ThreadID: id, WakerID: "actor", ChatID: id}).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		// chat 是本次请求的成员工作记录。
		chat string
		// conversation 是页面传入的团队会话。
		conversation string
		// actor 是来源 Chat 的执行者。
		actor string
		// allowed 表示能否读取对应执行。
		allowed bool
	}{{"ready", "ready", "actor", true}, {"ready", "other", "actor", false}, {"ready", "ready", "other", false}, {"pending", "pending", "actor", false}, {"automatic", "automatic", "actor", false}} {
		op := GetChatExecutionTrace{ChatID: tc.chat, ConversationID: tc.conversation}
		matched, err := op.authorizeThread(t.Context(), store, tc.actor)
		if !matched || (err == nil) != tc.allowed {
			t.Fatalf("case %+v: matched=%t, err=%v", tc, matched, err)
		}
	}
}
