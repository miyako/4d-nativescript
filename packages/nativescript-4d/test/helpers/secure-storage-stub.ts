export class SecureStorage {
  async get(): Promise<unknown> {
    return null;
  }
  async set(): Promise<boolean> {
    return true;
  }
  async remove(): Promise<boolean> {
    return true;
  }
  async removeAll(): Promise<boolean> {
    return true;
  }
}
