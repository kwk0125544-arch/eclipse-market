package market.eclipse.auction;

// 1초마다 깨어나 시간이 걸린 일을 처리하는 스레드
// - 매초: 끝난 경매 마감
// - 5초마다: 곧 끝나는 경매를 찜한 사람에게 알림
// - 60초마다: 결제 후 오래된 거래 자동 완료
class TimerThread extends Thread {
    private JdbcAuctionCloser closer;

    TimerThread(JdbcAuctionCloser closer) {
        super("auction-timer");
        this.closer = closer;
    }

    @Override
    public void run() {
        int seconds = 0;
        while (true) {
            try {
                Thread.sleep(1000);
            } catch (InterruptedException stop) {
                return;
            }
            seconds++;
            try {
                closer.closeDue();
                if (seconds >= 2 && (seconds - 2) % 5 == 0) {
                    Commands.FAVORITES.announceEndingSoon();
                }
                if (seconds >= 10 && (seconds - 10) % 60 == 0) {
                    Commands.TRADES.completeOverdue();
                }
            } catch (RuntimeException failure) {
                System.err.println("Timer task failed: " + failure.getMessage());
            }
        }
    }
}
