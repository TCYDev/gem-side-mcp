using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;

// GemSideMCP Windows key sandbox helper.
//
//   GscSandbox.exe --apply <capabilitySid> <mode>=<path> [<mode>=<path> ...]
//       mode all   : deny every right (data directory, browser extension storage)
//       mode write : deny write/delete/ACL/owner changes, reading stays allowed
//                    (bridge code, extension code, this helper's directory)
//       mode guard : this-folder-only deny of delete/delete-child/ACL/owner
//                    changes on an ancestor, so a protected directory cannot be
//                    renamed away and replaced by a look-alike
//   GscSandbox.exe --unprotect <capabilitySid> <path> [<path> ...]
//   GscSandbox.exe --protect <dataDir> <capabilitySid>        (legacy = all)
//   GscSandbox.exe --info                                      (caller elevation)
//   GscSandbox.exe <capabilitySid> <cwd> <exe> [args...]
//
// The run mode creates a restricted token whose restricting SID list contains
// the caller's user SID, its enabled non-administrative groups, an integrity
// SID and a per-install capability SID. Deny ACEs for the capability SID are
// only reachable through the restricting check, so normal processes (including
// the bridge itself) keep access while the sandboxed child is refused.
//
// The child token is also de-elevated: all privileges except
// SeChangeNotifyPrivilege are removed (no SeBackup/SeRestore/SeTakeOwnership),
// administrator-equivalent groups become deny-only and the integrity level is
// capped at Medium. Without this an elevated bridge would hand the child
// backup semantics that bypass every ACL.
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
        SID_AND_ATTRIBUTES[] sidsToDisable,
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
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetFileSecurityW(string lpFileName, uint securityInformation, byte[] pSecurityDescriptor);

    const uint DISABLE_MAX_PRIVILEGE = 0x1;
    const uint SE_GROUP_ENABLED = 0x4;
    const uint SE_GROUP_INTEGRITY = 0x20;
    const uint DACL_SECURITY_INFORMATION = 0x4;
    const int MEDIUM_RID = 0x2000;

    const FileSystemRights WriteRights =
        FileSystemRights.WriteData | FileSystemRights.AppendData |
        FileSystemRights.WriteExtendedAttributes | FileSystemRights.WriteAttributes |
        FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
        FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
    const FileSystemRights GuardRights =
        FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
        FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;

    // Groups that UAC filters out of a standard-user token.
    static readonly HashSet<string> AdminLikeBuiltin = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "S-1-5-32-544", // Administrators
        "S-1-5-32-547", // Power Users
        "S-1-5-32-548", // Account Operators
        "S-1-5-32-549", // Server Operators
        "S-1-5-32-550", // Print Operators
        "S-1-5-32-551", // Backup Operators
        "S-1-5-32-552", // Replicator
        "S-1-5-32-556", // Network Configuration Operators
        "S-1-5-32-578", // Hyper-V Administrators
        "S-1-5-114",    // Local account and member of Administrators group
    };
    static readonly HashSet<string> AdminLikeDomainRids = new HashSet<string>
    {
        "498", "512", "516", "517", "518", "519", "520", "521", "553",
    };

    static bool IsAdminLike(string sid)
    {
        if (AdminLikeBuiltin.Contains(sid)) return true;
        if (sid.StartsWith("S-1-5-21-", StringComparison.OrdinalIgnoreCase))
        {
            int i = sid.LastIndexOf('-');
            if (i > 0 && AdminLikeDomainRids.Contains(sid.Substring(i + 1))) return true;
        }
        return false;
    }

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

    static string SidText(IntPtr sidPtr)
    {
        string text;
        if (!ConvertSidToStringSidW(sidPtr, out text)) return null;
        return text;
    }

    // ---------------------------------------------------------------- ACLs

    static bool HasDeny(FileSystemSecurity sec, SecurityIdentifier sid, FileSystemRights rights, InheritanceFlags inh)
    {
        foreach (FileSystemAccessRule r in sec.GetAccessRules(true, false, typeof(SecurityIdentifier)))
        {
            if (r.AccessControlType != AccessControlType.Deny) continue;
            if (!r.IdentityReference.Equals(sid)) continue;
            if ((r.FileSystemRights & rights) != rights) continue;
            if (r.InheritanceFlags != inh || r.PropagationFlags != PropagationFlags.None) continue;
            return true;
        }
        return false;
    }

    // Returns "OK" (added), "SKIP" (already present) or throws.
    static string ApplyOne(SecurityIdentifier sid, string mode, string target)
    {
        bool isDir = Directory.Exists(target);
        if (!isDir && !File.Exists(target)) throw new Exception("path does not exist");
        FileSystemRights rights;
        bool inherit;
        switch (mode)
        {
            case "all": rights = FileSystemRights.FullControl; inherit = true; break;
            case "write": rights = WriteRights; inherit = true; break;
            case "guard": rights = GuardRights; inherit = false; break;
            default: throw new Exception("unknown mode " + mode);
        }
        InheritanceFlags inh = (isDir && inherit)
            ? (InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit)
            : InheritanceFlags.None;

        FileSystemSecurity sec = isDir
            ? (FileSystemSecurity)new DirectoryInfo(target).GetAccessControl(AccessControlSections.Access)
            : (FileSystemSecurity)new FileInfo(target).GetAccessControl(AccessControlSections.Access);
        if (HasDeny(sec, sid, rights, inh)) return "SKIP";
        sec.AddAccessRule(new FileSystemAccessRule(sid, rights, inh, PropagationFlags.None, AccessControlType.Deny));

        if (inh == InheritanceFlags.None)
        {
            // Non-inheritable change: write this object's DACL only. Avoids the
            // recursive re-propagation SetNamedSecurityInfo would do on an
            // ancestor such as the user profile directory.
            byte[] sd = sec.GetSecurityDescriptorBinaryForm();
            if (!SetFileSecurityW(target, DACL_SECURITY_INFORMATION, sd))
                throw new Exception("SetFileSecurity failed: " + Marshal.GetLastWin32Error());
        }
        else if (isDir)
        {
            new DirectoryInfo(target).SetAccessControl((DirectorySecurity)sec);
        }
        else
        {
            new FileInfo(target).SetAccessControl((FileSecurity)sec);
        }
        return "OK";
    }

    static int Apply(string[] args)
    {
        if (args.Length < 3)
        {
            Console.Error.WriteLine("usage: GscSandbox.exe --apply <capabilitySid> <mode>=<path> ...");
            return 2;
        }
        SecurityIdentifier sid;
        try { sid = new SecurityIdentifier(args[1]); }
        catch (Exception ex) { Console.Error.WriteLine("bad sid: " + ex.Message); return 2; }
        int failures = 0;
        for (int i = 2; i < args.Length; i++)
        {
            string spec = args[i];
            int eq = spec.IndexOf('=');
            if (eq <= 0) { Console.WriteLine("FAIL\t?\t" + spec + "\tbad spec"); failures++; continue; }
            string mode = spec.Substring(0, eq);
            string target = spec.Substring(eq + 1);
            try
            {
                Console.WriteLine(ApplyOne(sid, mode, target) + "\t" + mode + "\t" + target);
            }
            catch (Exception ex)
            {
                failures++;
                Console.WriteLine("FAIL\t" + mode + "\t" + target + "\t" + ex.Message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' '));
            }
        }
        return failures == 0 ? 0 : 5;
    }

    static int Unprotect(string[] args)
    {
        if (args.Length < 3)
        {
            Console.Error.WriteLine("usage: GscSandbox.exe --unprotect <capabilitySid> <path> ...");
            return 2;
        }
        var sid = new SecurityIdentifier(args[1]);
        int failures = 0;
        for (int i = 2; i < args.Length; i++)
        {
            string target = args[i];
            try
            {
                bool isDir = Directory.Exists(target);
                if (!isDir && !File.Exists(target)) { Console.WriteLine("MISSING\t" + target); continue; }
                FileSystemSecurity sec = isDir
                    ? (FileSystemSecurity)new DirectoryInfo(target).GetAccessControl(AccessControlSections.Access)
                    : (FileSystemSecurity)new FileInfo(target).GetAccessControl(AccessControlSections.Access);
                bool any = false, inheritable = false;
                foreach (FileSystemAccessRule r in sec.GetAccessRules(true, false, typeof(SecurityIdentifier)))
                {
                    if (!r.IdentityReference.Equals(sid)) continue;
                    any = true;
                    if (r.InheritanceFlags != InheritanceFlags.None) inheritable = true;
                }
                if (!any) { Console.WriteLine("NONE\t" + target); continue; }
                sec.PurgeAccessRules(sid);
                if (inheritable)
                {
                    if (isDir) new DirectoryInfo(target).SetAccessControl((DirectorySecurity)sec);
                    else new FileInfo(target).SetAccessControl((FileSecurity)sec);
                }
                else if (!SetFileSecurityW(target, DACL_SECURITY_INFORMATION, sec.GetSecurityDescriptorBinaryForm()))
                {
                    throw new Exception("SetFileSecurity failed: " + Marshal.GetLastWin32Error());
                }
                Console.WriteLine("REMOVED\t" + target);
            }
            catch (Exception ex)
            {
                failures++;
                Console.WriteLine("FAIL\t" + target + "\t" + ex.Message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' '));
            }
        }
        return failures == 0 ? 0 : 5;
    }

    // ------------------------------------------------------------- run mode

    static IntPtr AllocSid(SecurityIdentifier sid, List<IntPtr> allocated)
    {
        byte[] bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        IntPtr p = Marshal.AllocHGlobal(bytes.Length);
        Marshal.Copy(bytes, 0, p, bytes.Length);
        allocated.Add(p);
        return p;
    }

    static IntPtr ReadTokenInfo(IntPtr token, int cls)
    {
        int len = 0;
        GetTokenInformation(token, cls, IntPtr.Zero, 0, out len);
        if (len <= 0) return IntPtr.Zero;
        IntPtr buf = Marshal.AllocHGlobal(len);
        if (!GetTokenInformation(token, cls, buf, len, out len))
        {
            Marshal.FreeHGlobal(buf);
            return IntPtr.Zero;
        }
        return buf;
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

            var restrict = new List<SecurityIdentifier>();
            var disable = new List<SecurityIdentifier>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            SecurityIdentifier userSid = null;

            // User SID (TokenUser).
            IntPtr userBuf = ReadTokenInfo(token, 1);
            if (userBuf != IntPtr.Zero)
            {
                allocated.Add(userBuf);
                SID_AND_ATTRIBUTES user = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(userBuf, typeof(SID_AND_ATTRIBUTES));
                string t = SidText(user.Sid);
                if (t != null && seen.Add(t)) { userSid = new SecurityIdentifier(t); restrict.Add(userSid); }
            }
            if (userSid == null)
            {
                Console.Error.WriteLine("cannot read token user");
                return 115;
            }

            // Enabled groups. Administrator-equivalent groups become deny-only
            // and stay out of the restricting list; deny-only groups of a split
            // token are left as they are.
            IntPtr groupBuf = ReadTokenInfo(token, 2);
            if (groupBuf != IntPtr.Zero)
            {
                allocated.Add(groupBuf);
                int count = Marshal.ReadInt32(groupBuf);
                int offset = IntPtr.Size == 8 ? 8 : 4;
                int structSize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                for (int i = 0; i < count; i++)
                {
                    IntPtr at = IntPtr.Add(groupBuf, offset + i * structSize);
                    SID_AND_ATTRIBUTES g = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(at, typeof(SID_AND_ATTRIBUTES));
                    if ((g.Attributes & SE_GROUP_ENABLED) == 0) continue;
                    if ((g.Attributes & SE_GROUP_INTEGRITY) != 0) continue;
                    string t = SidText(g.Sid);
                    if (t == null || !seen.Add(t)) continue;
                    if (IsAdminLike(t)) disable.Add(new SecurityIdentifier(t));
                    else restrict.Add(new SecurityIdentifier(t));
                }
            }

            // Integrity: keep the caller's level but never above Medium.
            int rid = MEDIUM_RID;
            IntPtr ilBuf = ReadTokenInfo(token, 25);
            if (ilBuf != IntPtr.Zero)
            {
                allocated.Add(ilBuf);
                SID_AND_ATTRIBUTES ilbl = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(ilBuf, typeof(SID_AND_ATTRIBUTES));
                string t = SidText(ilbl.Sid);
                if (t != null)
                {
                    int dash = t.LastIndexOf('-');
                    int cur;
                    if (dash > 0 && int.TryParse(t.Substring(dash + 1), out cur) && cur < MEDIUM_RID) rid = cur;
                }
            }
            var ilSid = new SecurityIdentifier("S-1-16-" + rid);
            if (seen.Add(ilSid.Value)) restrict.Add(ilSid);

            var denySid = new SecurityIdentifier(denySidText);
            if (seen.Add(denySid.Value)) restrict.Add(denySid);

            var restrictArr = new SID_AND_ATTRIBUTES[restrict.Count];
            for (int i = 0; i < restrict.Count; i++) { restrictArr[i].Sid = AllocSid(restrict[i], allocated); restrictArr[i].Attributes = 0; }
            var disableArr = new SID_AND_ATTRIBUTES[disable.Count];
            for (int i = 0; i < disable.Count; i++) { disableArr[i].Sid = AllocSid(disable[i], allocated); disableArr[i].Attributes = 0; }

            if (!CreateRestrictedToken(token, DISABLE_MAX_PRIVILEGE,
                    (uint)disableArr.Length, disableArr.Length > 0 ? disableArr : null,
                    0, IntPtr.Zero,
                    (uint)restrictArr.Length, restrictArr, out restricted))
            {
                Console.Error.WriteLine("CreateRestrictedToken failed: " + Marshal.GetLastWin32Error());
                return 112;
            }

            // TokenIntegrityLevel (25): TOKEN_MANDATORY_LABEL { SID_AND_ATTRIBUTES }.
            {
                IntPtr ilSidPtr = AllocSid(ilSid, allocated);
                int sz = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                IntPtr tml = Marshal.AllocHGlobal(sz);
                allocated.Add(tml);
                var sa = new SID_AND_ATTRIBUTES { Sid = ilSidPtr, Attributes = SE_GROUP_INTEGRITY };
                Marshal.StructureToPtr(sa, tml, false);
                if (!SetTokenInformation(restricted, 25, tml, sz + ilSid.BinaryLength))
                {
                    Console.Error.WriteLine("set integrity failed: " + Marshal.GetLastWin32Error());
                    return 116;
                }
            }

            // TokenOwner (4): the user, not a group that is now deny-only.
            {
                IntPtr ownerSidPtr = AllocSid(userSid, allocated);
                IntPtr to = Marshal.AllocHGlobal(IntPtr.Size);
                allocated.Add(to);
                Marshal.WriteIntPtr(to, ownerSidPtr);
                if (!SetTokenInformation(restricted, 4, to, IntPtr.Size))
                {
                    Console.Error.WriteLine("set owner failed: " + Marshal.GetLastWin32Error());
                    return 117;
                }
            }

            // TokenDefaultDacl (6): objects the child creates (process, pipes,
            // events) must stay usable by the child itself once Administrators
            // is deny-only; the bridge (user/Administrators/SYSTEM) keeps control.
            {
                var acl = new RawAcl(GenericAcl.AclRevision, 3);
                const int GENERIC_ALL = 0x10000000;
                acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, GENERIC_ALL, userSid, false, null));
                acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, GENERIC_ALL, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), false, null));
                acl.InsertAce(acl.Count, new CommonAce(AceFlags.None, AceQualifier.AccessAllowed, GENERIC_ALL, new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), false, null));
                byte[] aclBytes = new byte[acl.BinaryLength];
                acl.GetBinaryForm(aclBytes, 0);
                IntPtr aclPtr = Marshal.AllocHGlobal(aclBytes.Length);
                allocated.Add(aclPtr);
                Marshal.Copy(aclBytes, 0, aclPtr, aclBytes.Length);
                IntPtr dd = Marshal.AllocHGlobal(IntPtr.Size);
                allocated.Add(dd);
                Marshal.WriteIntPtr(dd, aclPtr);
                if (!SetTokenInformation(restricted, 6, dd, IntPtr.Size))
                {
                    Console.Error.WriteLine("set default dacl failed: " + Marshal.GetLastWin32Error());
                    return 118;
                }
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
            foreach (var p in allocated) Marshal.FreeHGlobal(p);
        }
    }

    // Prints "elevated=<0|1> integrity=<rid> admin=<0|1>" for the caller.
    static int Info()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0008, out token)) { Console.WriteLine("elevated=? integrity=? admin=?"); return 0; }
        try
        {
            int elevated = 0, rid = -1, admin = 0;
            IntPtr b = ReadTokenInfo(token, 20); // TokenElevation
            if (b != IntPtr.Zero) { elevated = Marshal.ReadInt32(b) != 0 ? 1 : 0; Marshal.FreeHGlobal(b); }
            IntPtr il = ReadTokenInfo(token, 25);
            if (il != IntPtr.Zero)
            {
                SID_AND_ATTRIBUTES s = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(il, typeof(SID_AND_ATTRIBUTES));
                string t = SidText(s.Sid);
                if (t != null) int.TryParse(t.Substring(t.LastIndexOf('-') + 1), out rid);
                Marshal.FreeHGlobal(il);
            }
            IntPtr g = ReadTokenInfo(token, 2);
            if (g != IntPtr.Zero)
            {
                int count = Marshal.ReadInt32(g);
                int offset = IntPtr.Size == 8 ? 8 : 4;
                int structSize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
                for (int i = 0; i < count; i++)
                {
                    SID_AND_ATTRIBUTES a = (SID_AND_ATTRIBUTES)Marshal.PtrToStructure(IntPtr.Add(g, offset + i * structSize), typeof(SID_AND_ATTRIBUTES));
                    if ((a.Attributes & SE_GROUP_ENABLED) == 0) continue;
                    string t = SidText(a.Sid);
                    if (t != null && IsAdminLike(t)) { admin = 1; break; }
                }
                Marshal.FreeHGlobal(g);
            }
            Console.WriteLine("elevated=" + elevated + " integrity=" + rid + " admin=" + admin);
            return 0;
        }
        finally { CloseHandle(token); }
    }

    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--info") return Info();
        if (args.Length > 0 && args[0] == "--apply") return Apply(args);
        if (args.Length > 0 && args[0] == "--unprotect") return Unprotect(args);
        if (args.Length > 0 && args[0] == "--protect")
        {
            if (args.Length < 3)
            {
                Console.Error.WriteLine("usage: GscSandbox.exe --protect <dataDir> <capabilitySid>");
                return 2;
            }
            return Apply(new[] { "--apply", args[2], "all=" + args[1] });
        }
        return Run(args);
    }
}
