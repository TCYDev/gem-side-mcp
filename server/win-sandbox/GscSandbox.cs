using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

// GemSideMCP Windows key sandbox helper.
//
//   GscSandbox.exe --protect <dataDir> <capabilitySid>
//   GscSandbox.exe <capabilitySid> <cwd> <exe> [args...]
//
// The helper creates a restricted token whose restricting SID list contains
// the caller's enabled groups/user/integrity SID plus a per-data-directory
// capability SID. A Deny ACE for that capability SID on the data directory is
// only reachable through the restricting check, so normal user processes
// (including the bridge) keep access while the sandboxed child is refused.
class GscSandbox
{
    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr hObject);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, int tokenInformationLength, out int returnLength);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, int tokenInformationLength);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(
        IntPtr existingTokenHandle,
        uint flags,
        uint disableSidCount,
        IntPtr sidsToDisable,
        uint deletePrivilegeCount,
        IntPtr privilegesToDelete,
        uint sidsToRestrictCount,
        SID_AND_ATTRIBUTES[] sidsToRestrict,
        out IntPtr newTokenHandle);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUserW(
        IntPtr hToken,
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertSidToStringSidW(IntPtr sid, out string stringSid);

    static string Quote(string s)
    {
        if (s == null || s.Length == 0) return "\"\"";
        if (s.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return s;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in s)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
                continue;
            }
            if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
            sb.Append(c);
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static bool AddSid(List<SecurityIdentifier> list, HashSet<string> seen, IntPtr sidPtr)
    {
        try
        {
            string text;
            if (!ConvertSidToStringSidW(sidPtr, out text)) return false;
            if (!seen.Add(text)) return false;
            list.Add(new SecurityIdentifier(text));
            return true;
        }
        catch { return false; }
    }

    static int Protect(string[] args)
    {
        if (args.Length < 3)
        {
            Console.Error.WriteLine("usage: GscSandbox.exe --protect <dataDir> <capabilitySid>");
            return 2;
        }
        try
        {
            string dir = args[1];
            var sid = new SecurityIdentifier(args[2]);
            var di = new DirectoryInfo(dir);
            if (!di.Exists)
            {
                Console.Error.WriteLine("data directory does not exist: " + dir);
                return 3;
            }
            DirectorySecurity ds = di.GetAccessControl(AccessControlSections.Access);
            bool present = false;
            foreach (FileSystemAccessRule r in ds.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            {
                if (r.AccessControlType == AccessControlType.Deny && r.IdentityReference.Equals(sid))
                {
                    present = true;
                    break;
                }
            }
            if (!present)
            {
                ds.AddAccessRule(new FileSystemAccessRule(
                    sid,
                    FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None,
                    AccessControlType.Deny));
                di.SetAccessControl(ds);
            }
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("protect failed: " + ex.Message);
            return 4;
        }
    }

    static int Run(string[] args)
    {
        if (args.Length < 3)
        {
            Console.Error.WriteLine("usage: GscSandbox.exe <capabilitySid> <cwd> <exe> [args...]");
            return 2;
        }
        string denySidText = args[0];
        string cwd = args[1];

        IntPtr token = IntPtr.Zero;
        IntPtr restricted = IntPtr.Zero;
        IntPtr integrityBuf = IntPtr.Zero;
        int integrityLen = 0;
        var allocated = new List<IntPtr>();
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
        try
        {
            uint access = 0x0002 | 0x0008 | 0x0001 | 0x0080; // DUPLICATE | QUERY | ASSIGN_PRIMARY | ADJUST_DEFAULT
            if (!OpenProcessToken(GetCurrentProcess(), access, out token))
            {
                Console.Error.WriteLine("OpenProcessToken failed: " + Marshal.GetLastWin32Error());
                return 111;
            }

            var sids = new List<SecurityIdentifier>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            // Explicit user SID (TokenUser).
            int infoLen = 0;
            GetTokenInformation(token, 1, IntPtr.Zero, 0, out infoLen);
            if (infoLen > 0)
            {
                IntPtr userBuf = Marshal.AllocHGlobal(infoLen);
                try
                {
                    if (GetTokenInformation(token, 1, userBuf, infoLen, out infoLen))
                    {
                        SID_AND_ATTRIBUTES user = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(userBuf, typeof(SID_AND_ATTRIBUTES));
                        AddSid(sids, seen, user.Sid);
                    }
                }
                finally { Marshal.FreeHGlobal(userBuf); }
            }

            // Enabled group SIDs only (avoid reviving deny-only groups such as a
            // split Administrators token).
            int groupLen = 0;
            GetTokenInformation(token, 2, IntPtr.Zero, 0, out groupLen);
            if (groupLen > 0)
            {
                IntPtr groupBuf = Marshal.AllocHGlobal(groupLen);
                try
                {
                    if (GetTokenInformation(token, 2, groupBuf, groupLen, out groupLen))
                    {
                        int count = Marshal.ReadInt32(groupBuf);
                        int offset = IntPtr.Size == 8 ? 8 : 4;
                        int structSize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                        for (int i = 0; i < count; i++)
                        {
                            IntPtr at = IntPtr.Add(groupBuf, offset + i * structSize);
                            SID_AND_ATTRIBUTES g = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(at, typeof(SID_AND_ATTRIBUTES));
                            if ((g.Attributes & 0x4u) == 0) continue; // SE_GROUP_ENABLED
                            AddSid(sids, seen, g.Sid);
                        }
                    }
                }
                finally { Marshal.FreeHGlobal(groupBuf); }
            }

            // Integrity label: include it in the restricting list and restore it
            // explicitly on the new token (CreateRestrictedToken otherwise yields Low).
            GetTokenInformation(token, 25, IntPtr.Zero, 0, out integrityLen);
            if (integrityLen > 0)
            {
                integrityBuf = Marshal.AllocHGlobal(integrityLen);
                if (!GetTokenInformation(token, 25, integrityBuf, integrityLen, out integrityLen))
                {
                    Marshal.FreeHGlobal(integrityBuf);
                    integrityBuf = IntPtr.Zero;
                }
                else
                {
                    SID_AND_ATTRIBUTES ilbl = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(integrityBuf, typeof(SID_AND_ATTRIBUTES));
                    AddSid(sids, seen, ilbl.Sid);
                }
            }

            var denySid = new SecurityIdentifier(denySidText);
            if (seen.Add(denySid.Value)) sids.Add(denySid);

            var arr = new SID_AND_ATTRIBUTES[sids.Count];
            for (int i = 0; i < sids.Count; i++)
            {
                byte[] bytes = new byte[sids[i].BinaryLength];
                sids[i].GetBinaryForm(bytes, 0);
                IntPtr p = Marshal.AllocHGlobal(bytes.Length);
                Marshal.Copy(bytes, 0, p, bytes.Length);
                allocated.Add(p);
                arr[i].Sid = p;
                arr[i].Attributes = 0;
            }

            if (!CreateRestrictedToken(token, 0, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)arr.Length, arr, out restricted))
            {
                Console.Error.WriteLine("CreateRestrictedToken failed: " + Marshal.GetLastWin32Error());
                return 112;
            }
            if (integrityBuf != IntPtr.Zero)
            {
                if (!SetTokenInformation(restricted, 25, integrityBuf, integrityLen))
                    Console.Error.WriteLine("SetTokenInformation warning: " + Marshal.GetLastWin32Error());
                Marshal.FreeHGlobal(integrityBuf);
                integrityBuf = IntPtr.Zero;
            }

            var sb = new StringBuilder();
            for (int i = 2; i < args.Length; i++)
            {
                if (i > 2) sb.Append(' ');
                sb.Append(Quote(args[i]));
            }
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
            si.hStdInput = GetStdHandle(-10);
            si.hStdOutput = GetStdHandle(-11);
            si.hStdError = GetStdHandle(-12);

            // CREATE_NO_WINDOW to match the bridge's hidden command runner.
            if (!CreateProcessAsUserW(restricted, null, sb, IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, cwd, ref si, out pi))
            {
                Console.Error.WriteLine("CreateProcessAsUserW failed: " + Marshal.GetLastWin32Error());
                return 113;
            }
            WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
            uint code = 0;
            GetExitCodeProcess(pi.hProcess, out code);
            return unchecked((int)code);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("sandbox helper exception: " + ex.Message);
            return 114;
        }
        finally
        {
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (restricted != IntPtr.Zero) CloseHandle(restricted);
            if (token != IntPtr.Zero) CloseHandle(token);
            if (integrityBuf != IntPtr.Zero) Marshal.FreeHGlobal(integrityBuf);
            foreach (var p in allocated) Marshal.FreeHGlobal(p);
        }
    }

    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--protect") return Protect(args);
        return Run(args);
    }
}
