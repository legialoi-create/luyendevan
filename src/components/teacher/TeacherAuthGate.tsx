import { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { apiJson } from '../../lib/api.ts';

interface AuthState {
  needsInitialSetup: boolean;
  envPasswordConfigured: boolean;
  username: string;
}

interface TeacherAuthGateProps {
  token: string | null;
  mustChangePassword: boolean;
  onAuthenticated: (token: string, mustChangePassword: boolean) => void;
  onPasswordChanged: () => void;
  onLogout: () => void;
}

export function TeacherAuthGate({
  token,
  mustChangePassword,
  onAuthenticated,
  onPasswordChanged,
  onLogout,
}: TeacherAuthGateProps) {
  const [authState, setAuthState] = useState<AuthState | null>(null);
  const [loading, setLoading] = useState(true);

  const [username, setUsername] = useState('thuyloi1970');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiJson<AuthState>('/api/teacher/auth/state')
      .then((res) => {
        if (active) {
          setAuthState(res);
          setUsername(res.username || 'thuyloi1970');
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Lỗi kết nối máy chủ.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSetupInitial(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiJson<{ token: string; mustChangePassword: boolean }>(
        '/api/teacher/auth/setup-initial',
        {
          method: 'POST',
          body: JSON.stringify({ username, newPassword }),
        }
      );
      onAuthenticated(res.token, res.mustChangePassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể khởi tạo mật khẩu.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiJson<{ token: string; mustChangePassword: boolean }>(
        '/api/teacher/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        }
      );
      setPassword('');
      onAuthenticated(res.token, res.mustChangePassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForceChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu mới xác nhận không khớp.');
      return;
    }
    setSubmitting(true);
    try {
      await apiJson(
        '/api/teacher/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword, newPassword }),
        },
        token
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể đổi mật khẩu.');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center text-sm text-slate-500">
        Đang kiểm tra trạng thái xác thực giáo viên...
      </div>
    );
  }

  // Case 1: Logged in with initial password -> forced password change
  if (token && mustChangePassword) {
    return (
      <div className="max-w-md mx-auto px-4 py-12">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700">
              <KeyRound className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Bắt buộc đổi mật khẩu lần đăng nhập đầu tiên
            </h1>
            <p className="text-sm text-slate-600">
              Để bảo vệ sổ điểm và hướng dẫn chấm, giáo viên <strong>{username}</strong> cần đổi mật
              khẩu khởi tạo sang mật khẩu riêng trước khi sử dụng hệ thống.
            </p>
          </div>

          <form onSubmit={handleForceChangePassword} className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Mật khẩu khởi tạo hiện tại
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Mật khẩu mới (tối thiểu 8 ký tự, gồm cả chữ và số)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Nhập lại mật khẩu mới
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                {error}
              </div>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Đang cập nhật...' : 'Lưu mật khẩu mới'}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="px-4 py-3 rounded-xl border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Đăng xuất
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // Case 2: First-run initial password setup (when TEACHER_INITIAL_PASSWORD is not configured yet)
  if (authState?.needsInitialSetup) {
    return (
      <div className="max-w-md mx-auto px-4 py-12">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="space-y-1.5">
            <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Thiết lập mật khẩu quản trị giáo viên
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Đây là lần chạy đầu tiên cho tài khoản giáo viên{' '}
              <strong className="font-mono">{authState.username}</strong>. Hãy đặt mật khẩu bảo mật
              để quản lý đề thi, danh sách lớp và sổ điểm.
            </p>
          </div>

          <form onSubmit={handleSetupInitial} className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Tên đăng nhập quản trị
              </label>
              <input
                type="text"
                value={username}
                readOnly
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Mật khẩu mới (ít nhất 8 ký tự, có cả chữ và số)
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Xác nhận mật khẩu
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Đang khởi tạo...' : 'Khởi tạo mật khẩu & Đăng nhập'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Case 3: Standard Teacher Login
  return (
    <div className="max-w-md mx-auto px-4 py-12">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
        <div className="space-y-1.5">
          <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700">
            <Lock className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Đăng nhập khu vực Giáo viên</h1>
          <p className="text-sm text-slate-600">
            Chỉ giáo viên được phân quyền tại Trường THCS Nam Cửa Việt mới có quyền xem sổ điểm,
            hướng dẫn chấm và cập nhật dữ liệu.
          </p>
        </div>

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Tên đăng nhập</label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Mật khẩu</label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-60 cursor-pointer"
          >
            {submitting ? 'Đang xác thực...' : 'Đăng nhập quản trị'}
          </button>
        </form>
      </div>
    </div>
  );
}
