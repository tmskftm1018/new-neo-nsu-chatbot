// Windows x64, .NET Framework 4.8, per-user installation. No elevation.
using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;
using System.Runtime.InteropServices;
[assembly: AssemblyProduct("New Neo")]
[assembly: AssemblyTitle("New Neo Setup")]
[assembly: AssemblyVersion("1.0.0.0")]
class NewNeoSetup {
  const string Name = "New Neo 남서울대 챗봇";
  static string Folder(Environment.SpecialFolder f) {
    string path = Environment.GetFolderPath(f);
    if (String.IsNullOrWhiteSpace(path)) throw new IOException("Windows folder not found.");
    return path;
  }
  [STAThread]
  static int Main(string[] args) {
    bool verify = args.Length == 2 && args[0] == "--test-install";
    if (args.Length > 0 && !verify) return 2;
    try {
      string dir = verify ? Path.GetFullPath(args[1]) : Path.Combine(Folder(Environment.SpecialFolder.LocalApplicationData),"Programs","NewNeo","2026.12.15");
      string shortcut = Path.Combine(verify ? dir : Folder(Environment.SpecialFolder.DesktopDirectory),Name+" (설치본).lnk");
      if (!verify && MessageBox.Show("현재 계정에 New Neo를 설치하고 바탕화면에 바로가기를 만듭니다.\n\n"+dir+"\n\nMicrosoft Edge와 약 500MB의 공간이 필요합니다.\n프로그램을 제거하려면 앱을 닫고 위 폴더와 바로가기를 삭제하세요. 별도로 저장된 키와 기록은 유지됩니다.",Name,MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK) return 0;
      if (Directory.Exists(dir) || File.Exists(shortcut)) throw new IOException("기존 설치 폴더 또는 바로가기가 있어 설치를 중단했습니다.\n"+dir);
      Directory.CreateDirectory(dir);
      using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("NewNeo.zip"))
      using (ZipArchive archive = new ZipArchive(stream, ZipArchiveMode.Read)) {
        foreach (var file in archive.Entries) {
          string dest = Path.GetFullPath(Path.Combine(dir,file.FullName));
          if (!dest.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
          if (file.Name.Length == 0) continue;
          Directory.CreateDirectory(Path.GetDirectoryName(dest));
          file.ExtractToFile(dest,false);
        }
      }
      string node = Path.Combine(dir,"node.exe"), entry = Path.Combine(dir,"build","local-server.mjs");
      if(!File.Exists(node) || !File.Exists(entry)) throw new InvalidDataException();
      dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
      dynamic link = shell.CreateShortcut(shortcut);
      link.TargetPath = node;
      link.Arguments = "\"" + entry + "\" --open";
      link.WorkingDirectory = dir;
      link.WindowStyle = 7;
      link.Description = Name;
      link.Save();
      Marshal.FinalReleaseComObject(link);
      Marshal.FinalReleaseComObject(shell);
      if (!verify) MessageBox.Show("설치가 완료되었습니다.\n바탕화면에서 "+Name+" (설치본)을 여세요.",Name);
      return 0;
    } catch(Exception e) {
      if(verify) Console.Error.WriteLine(e.Message);
      else MessageBox.Show(e.Message,Name,MessageBoxButtons.OK, MessageBoxIcon.Error);
      return 1;
    }
  }
}
